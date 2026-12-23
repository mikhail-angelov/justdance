import type { Song } from '../types'
import { rememberPlay } from './library'

// Gameplay events confirm scores on the server. Product goals must stay out of that log.
const channels = {
  start:'game', preview:'game', finish:'game', interrupted:'game',
  untracked:'game', failed:'game', exit:'game', pagehide:'game',
  share_click:'goal', share_open:'goal', share_play:'goal',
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
  if (name==='start' && history.state?.sharedTrack===song.id) {
    history.replaceState({...history.state,sharedTrack:null},'')
    event(song,'share_play')
  }
}

export function shareLink(hash:string) {
  const url = new URL(location.pathname,location.origin)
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
