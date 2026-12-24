import type { Song } from '../types'
import type { Round } from './round'
import { read, rememberPlay } from './library'

// Gameplay events confirm scores on the server. Product goals must stay out of that log.
const channels = {
  start:'game', preview:'game', finish:'game', interrupted:'game',
  untracked:'game', failed:'game', exit:'game', pagehide:'game',
  share_click:'goal', share_open:'goal', share_play:'goal',
  game_start:'goal', preview_start:'goal', first_scored_play:'goal', first_finish:'goal', return_7d:'goal',
  camera_denied:'goal', camera_failed:'goal', camera_lost:'goal', model_failed:'goal', motion_failed:'goal', video_failed:'goal',
} as const
type Metric = keyof typeof channels

type Metrika = (counter:number, method:'reachGoal', name:Metric, params:{
  track_id:string, category:'dance'|'fitness'
}) => void

function send(endpoint:'events'|'media', data:object) {
  void fetch('/api/'+endpoint,{
    method:'POST', keepalive:true, headers:{'Content-Type':'application/json'}, body:JSON.stringify(data),
  }).catch(()=>{})
}

export function reportMedia(song:Song, data:Record<string,string|number>) {
  const payload = {id:song.id,...data}
  console.info('[video]',payload)
  if (!song.personal) send('media',payload)
}

const milestoneKey = 'move.milestones'
const milestones = read<{first?:number,finished?:boolean,returned?:boolean}>(milestoneKey,{})
function saveMilestones() {
  try { localStorage.setItem(milestoneKey,JSON.stringify(milestones)) } catch {}
}

// Visible seconds are accumulated from tracked poses. Skipping ahead cannot earn this goal.
let measured:Round | undefined
export function reportProgress(song:Song, round:Round) {
  if (round===measured || song.personal || song.device || milestones.returned || !import.meta.env.VITE_METRIKA_ID) return
  if (!round.players.some(({score})=>score.points>0 && score.visibleSeconds>=60)) return
  measured = round
  const now = Date.now()
  if (!milestones.first) {
    milestones.first = now
    saveMilestones()
    event(song,'first_scored_play')
  } else if (now>milestones.first && now-milestones.first<=7*86400000 &&
      new Date(now).toDateString()!==new Date(milestones.first).toDateString()) {
    milestones.returned = true
    saveMilestones()
    event(song,'return_7d')
  }
}

export function event(song:Song, name:Metric) {
  if (channels[name]==='goal') {
    if (song.personal || song.device) return
    const counter = import.meta.env.VITE_METRIKA_ID
    if (!counter) return
    try {
      const {ym} = window as Window & {ym?:Metrika}
      ym?.(counter,'reachGoal',name,{track_id:song.id,category:song.fitness ? 'fitness' : 'dance'})
    } catch { /* Analytics must not interrupt sharing or playback. */ }
    return
  }
  if (name==='start' || name==='preview') rememberPlay(song,name)
  if (!song.device) send('events',{id:song.id,action:name})
  if (name==='start') event(song,'game_start')
  if (name==='preview') event(song,'preview_start')
  if (name==='failed') event(song,'video_failed')
  if (name==='finish' && !song.personal && !song.device && import.meta.env.VITE_METRIKA_ID && !milestones.finished) {
    milestones.finished = true
    saveMilestones()
    event(song,'first_finish')
  }
  if (name==='start' && history.state?.sharedTrack===song.id) {
    history.replaceState({...history.state,sharedTrack:null},'')
    event(song,'share_play')
  }
}

export function shareLink(hash:string) {
  const url = new URL('/',location.origin)
  url.searchParams.set('ref','share')
  url.hash = hash
  return url.href
}

// Consume the marker once. The history entry survives preview → camera and reloads.
export function openReferral(song?:Song) {
  const url = new URL(location.href)
  if (url.searchParams.get('ref')!=='share') return
  url.searchParams.delete('ref')
  const shared = song && !history.state?.fromMenu && !song.personal && !song.device
  history.replaceState({...history.state,sharedTrack:shared ? song.id : null},'',url)
  if (shared) event(song,'share_open')
}
