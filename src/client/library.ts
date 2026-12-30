import type { Song, Track } from '../types'
import { validTrack } from '../track'
import { get, set, setMany, delMany } from 'idb-keyval'
import presets from '../../songs.json'
import { difficulty } from './difficulty'
import { verifySources } from './sources'
import { cdnUrl } from './cdn'

const local = import.meta.env.DEV || ['localhost','127.0.0.1','[::1]'].includes(location.hostname)
export const assetOrigin = local ? '' : document.documentElement.dataset.assets || ''

export function trackAsset(song: Song, ext: 'jpg' | 'json') {
  if (!assetOrigin || song.personal || song.base) return
  const path = ext === 'jpg' ? song.coverUrl : song.trackUrl
  const file = path?.match(/^\/track-assets\/([a-f0-9]{64}\.(?:jpg|bin))$/)?.[1]
  if (!file) return
  return {cdn:cdnUrl(assetOrigin+'/assets/'+file),s3:'/api/r2/assets/'+file}
}

const bundled = presets.map(song=>({...song,video:assetOrigin ? undefined : '/videos/'+song.id+'.mp4'}))
const allSongs: Song[] = [...bundled]
export let songs = allSongs

export function useServerCatalog(enabled: boolean) {
  songs = enabled ? allSongs.filter(song=>!song.personal && !song.device && (song.r2?.video || song.video)) : allSongs
}
export const popularity: Record<string,number> = {}
const localKey = 'move.mySongs'
export function read<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback } catch { return fallback }
}
// Serialize read-modify-write across tabs, including changes to the motion data.
function editLibrary<T>(edit: (mine: Song[]) => T | Promise<T>) {
  return navigator.locks.request(localKey,async ()=>{
    const mine: Song[] = JSON.parse(localStorage.getItem(localKey) || '[]')
    const result = await edit(mine)
    localStorage.setItem(localKey,JSON.stringify(mine))
    return result
  })
}
const recent = read<Record<string,number>>('move.recent',{})
export function lastPlay(s: Song) { return recent[s.id] ?? 0 }

export function providerID(raw: string, kind: 'youtube'|'rutube') {
  if (!raw.trim()) return ''
  let url
  try { url = new URL(raw.trim()) } catch { throw Error(UI.urlHttps) }
  const host = url.hostname.replace(/^(www|m|music)\./, '')
  const [,part,token] = url.pathname.split('/')
  if (['https:','http:'].includes(url.protocol)) {
    if (kind === 'youtube') {
      const id = host === 'youtu.be' ? part : host === 'youtube.com'
        ? part === 'watch' ? url.searchParams.get('v') : ['shorts','embed','live'].includes(part) ? token : '' : ''
      if (id && /^[\w-]{11}$/.test(id)) return id
    } else if (host === 'rutube.ru') {
      const id = url.pathname.match(/^\/(?:video\/(?:private\/)?|shorts\/|play\/embed\/)([a-f0-9]{32})\/?$/i)?.[1]
      if (id) return id.toLowerCase()
    }
  }
  throw Error(UI.checkLink + (kind === 'youtube' ? 'YouTube' : 'Rutube'))
}

export function parseRutube(raw: string) {
  const rutube = providerID(raw,'rutube')
  if (!rutube) return {rutube:'',rutubeKey:''}
  const url = new URL(raw)
  const rutubeKey = url.searchParams.get('p') || ''
  if ((url.pathname.includes('/private/') || rutubeKey) && !/^[\w-]{1,256}$/.test(rutubeKey)) {
    throw Error(UI.privateLink)
  }
  return {rutube,rutubeKey}
}

export function rutubeLink(song: Pick<Song,'rutube'|'rutubeKey'>) {
  if (!song.rutube) return ''
  return song.rutubeKey
    ? 'https://rutube.ru/video/private/'+song.rutube+'/?p='+encodeURIComponent(song.rutubeKey)
    : 'https://rutube.ru/video/'+song.rutube+'/'
}

const apiErrors: Record<string,string> = {
  rateLimit: UI.rateLimit,
  invalidSubmission: UI.invalidSubmission,
  fullQueue: UI.fullQueue,
  invalidEmail: UI.invalidEmail,
  invalidMessage: UI.invalidMessage,
  fullInbox: UI.fullInbox,
  badPassword: UI.badPassword,
  clearQueue: UI.clearQueue,
  badRequest: UI.badRequest,
  invalidName: UI.invalidName,
  scoreChanged: UI.scoreChanged,
  scoreUnavailable: UI.scoreUnavailable,
  reviewChanged: UI.reviewChanged,
  unconfirmedDance: UI.unconfirmedDance,
}

export class ApiError extends Error {
  readonly code:string
  readonly status:number

  constructor(code:string,status:number) {
    super(apiErrors[code] || UI.offline)
    this.code = code
    this.status = status
  }
}

export async function post(url: string, body: unknown) {
  const r = await fetch('/api/'+url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  if (!r.ok) {
    const data = await r.json().catch(()=>({}))
    throw new ApiError(data?.error ?? '',r.status)
  }
  return r
}
export function rememberPlay(song: Song, action: 'start'|'preview') {
  recent[song.id] = Date.now()
  try { localStorage.setItem('move.recent',JSON.stringify(recent)) } catch {}
  if (action === 'start') popularity[song.id] = (popularity[song.id] || 0)+1
}

async function submit(song: Song) {
  const track = song.freestyle ? undefined : await get(song.id)
  if (!song.freestyle && !track) throw Error(UI.noMotion)
  // Pending songs saved before submission IDs were introduced already have a unique local ID.
  await post('submissions',{song:{...song,submissionId:song.submissionId ?? song.id},track})
  await editLibrary(mine=>{
    const current = mine.find(s=>s.id===song.id && s.submissionId===song.submissionId)
    if (current) current.pending = false
  })
  song.pending = false
}
export async function refresh() {
  let shared: Song[] = bundled
  let issue = ''
  try {
    const response = await fetch('/api/catalog',{signal:AbortSignal.timeout(6000)})
    if (!response.ok) throw Error('HTTP '+response.status)
    const data = await response.json()
    if (!Array.isArray(data.songs) || !data.songs.length) throw Error(UI.emptyReply)
    shared = data.songs
    for (const {r2} of shared) {
      if (!r2) continue
      r2.video = cdnUrl(r2.video)
      if (r2.preview) r2.preview = cdnUrl(r2.preview)
    }
    Object.assign(popularity,data.popularity)
  } catch (error) {
    const cause = error instanceof TypeError ? UI.networkError : error instanceof SyntaxError ? UI.badReply :
      error instanceof DOMException ? UI.timedOut : (error as Error).message
    issue = UI.catalogError+cause+UI.builtIns
  }
  const mine = read<Song[]>(localKey,[])
  for (const song of mine.filter(s=>s.pending)) void submit(song).catch(()=>{})
  const personal = mine.filter(m=>!shared.some(s=>
    s.id===m.id || (m.youtube && m.youtube===s.youtube) || (m.rutube && m.rutube===s.rutube)))
  allSongs.splice(0,allSongs.length,...personal,...shared)
  return issue
}

async function fetchTrack(url: string, timeout: number) {
  const response = await fetch(url,{signal:AbortSignal.timeout(timeout)})
  if (!response.ok) throw Error('Missing track')
  const track = await response.json()
  if (!validTrack(track)) throw Error('Invalid track')
  return track
}

export async function loadTrack(song: Song): Promise<Track | null> {
  if (song.freestyle) return null
  if (song.personal) {
    const track = await get<Track>(song.id)
    if (!track) throw Error(UI.noMotion)
    return track
  }
  const url = song.trackUrl || (song.base ? song.base+'/track.json' : '/'+song.id+'.json')
  const key = 'track:'+song.id
  if (song.trackUrl) {
    const saved = await get<{url:string,track:Track}>(key).catch(()=>undefined)
    if (saved?.url === url) return saved.track
  }
  const asset = trackAsset(song,'json')
  const track = asset
    ? await fetchTrack(asset.cdn,3000).catch(()=>fetchTrack(asset.s3,4000)).catch(()=>fetchTrack(url,30000))
    : await fetchTrack(url,30000)
  if (song.trackUrl) void set(key,{url,track}).catch(()=>{})
  return track
}

function parseLink(raw: string) {
  let url: URL
  try { url = new URL(raw) } catch { throw Error(UI.pasteVideo) }
  if (/^(www\.)?rutube\.ru$/.test(url.hostname)) return parseRutube(raw)
  return {youtube:providerID(raw,'youtube')}
}

export async function suggestTitle(raw: string, signal: AbortSignal) {
  const link = parseLink(raw)
  const known = songs.find(s=>'youtube' in link ? s.youtube===link.youtube : s.rutube===link.rutube)
  if (known) return known.title
  if ('rutubeKey' in link && link.rutubeKey) return
  const url = 'youtube' in link
    ? 'https://www.youtube.com/oembed?format=json&url='+encodeURIComponent('https://www.youtube.com/watch?v='+link.youtube)
    : 'https://rutube.ru/api/video/'+link.rutube+'/'
  const response = await fetch(url,{signal,credentials:'omit',referrerPolicy:'no-referrer'})
  if (!response.ok) return
  const data = await response.json()
  if (typeof data.title==='string') return data.title.trim().slice(0,70)
}

async function addVideo(file: File, title: string, intro: string, fitness: boolean, meta: Partial<Song>, track?: Track) {
  const player = document.createElement('video')
  const src = URL.createObjectURL(file)
  try {
    await new Promise<void>((resolve,reject)=>{
      player.preload = 'metadata'
      player.onloadedmetadata = () => resolve()
      player.onerror = () => reject(Error(UI.deviceError))
      player.src = src
    })
    if (!player.videoWidth || !Number.isFinite(player.duration)) throw Error(UI.deviceError)
    // MOVE! packages can accompany either the original or the already trimmed MP4.
    const trimmed = track && Math.abs(track.frames.length/track.fps-player.duration)<=1
    const start = Number(intro || (trimmed ? 0 : meta.start ?? 0))
    if (start<0 || !Number.isFinite(start) || start>=player.duration) throw Error(UI.checkStart)
    const duration = player.duration-start
    if (track && Math.abs(track.frames.length/track.fps-duration)>1) throw Error(UI.lengthMismatch)
    const id = 'my-'+crypto.randomUUID()
    const song: Song = {id,title,artist:String(meta.artist || 'MP4').slice(0,65),device:true,personal:true,fitness,start,duration,
      freestyle:!track,level:track ? difficulty(track) : 0}
    try {
      await editLibrary(async mine=>{
        await setMany([['video:'+id,file],[id,track]])
        mine.unshift(song)
      })
    } catch (error) {
      await delMany(['video:'+id,id]).catch(()=>{})
      if ((error as Error).name==='QuotaExceededError') throw Error(UI.deviceFull,{cause:error})
      throw error
    }
    songs.unshift(song)
    return {song,warning:''}
  } finally {
    URL.revokeObjectURL(src)
  }
}

export async function addSong(form: HTMLFormElement) {
  const fields = new FormData(form)
  const title = String(fields.get('title') || '').trim().slice(0,70)
  if (!title) throw Error(UI.titleRequired)
  const file = fields.get('file') as File
  let track: Track | undefined
  let meta: Partial<Song> = {}
  if (file.name) {
    if (file.size > 7_900_000) throw Error(UI.fileSize)
    let data
    try { data = JSON.parse(await file.text()) } catch { throw Error(UI.motionJson) }
    meta = data.song || {}
    track = data.track || data
    if (!validTrack(track)) throw Error(UI.checkJoints)
  }
  const fitness = fields.get('category')==='fitness'
  const video = fields.get('video') as File
  if (video.name) return addVideo(video,title,String(fields.get('start') || ''),fitness,meta,track)
  let youtube = '', rutube = '', rutubeKey = ''
  const issues: string[] = []
  for (const [field,label] of [['url',UI.firstLink],['mirror',UI.secondLink]]) {
    const raw = String(fields.get(field) || '').trim()
    if (!raw) continue
    try {
      const link = parseLink(raw)
      if ('youtube' in link) {
        if (youtube) throw Error(UI.duplicateYT)
        youtube = link.youtube
      } else {
        if (rutube) throw Error(UI.duplicateRu)
        rutube = link.rutube
        rutubeKey = link.rutubeKey
      }
    } catch (error) {
      issues.push(label+' — '+(error as Error).message)
    }
  }
  if (meta.youtube && !/^[\w-]{11}$/.test(meta.youtube) || meta.rutube && !/^[a-f0-9]{32}$/.test(meta.rutube))
    throw Error(UI.checkMotionLinks)
  if (youtube && meta.youtube && youtube !== meta.youtube)
    throw Error(UI.mismatchYT)
  if (rutube && meta.rutube && rutube !== meta.rutube)
    throw Error(UI.mismatchRu)
  youtube ||= meta.youtube || ''
  if (!rutube && meta.rutube) ({rutube,rutubeKey} = parseRutube(rutubeLink(meta)))
  if (!youtube && !rutube) throw Error(issues.join(' ') || UI.needLink)
  const start = Number(fields.get('start') || meta.start || 0)
  const rutubeStart = Number(fields.get('rutubeStart') || meta.rutubeStart || start)
  if (![start,rutubeStart].every(n=>Number.isFinite(n)&&n>=0&&n<=86400)) throw Error(UI.checkStart)
  const sources = {title,youtube,rutube,rutubeKey,start,rutubeStart}
  try {
    const skipped = await verifySources(form,sources)
    if (skipped==='YouTube') sources.youtube = ''
    if (skipped==='Rutube') sources.rutube = sources.rutubeKey = ''
    if (skipped) issues.push(UI.badLink+skipped+UI.notVerified)
  } catch (error) {
    if (!issues.length || (error as Error).name==='AbortError') throw error
    throw Error(issues.join(' ')+' '+(error as Error).message,{cause:error})
  }
  const matches = (s: Song) => (sources.youtube && s.youtube===sources.youtube)||(sources.rutube && s.rutube===sources.rutube)
  if (songs.some(s=>!s.personal && matches(s))) throw Error(UI.alreadyAdded)
  const song = await editLibrary(async mine=>{
    const index = mine.findIndex(matches)
    const duplicate = mine[index]
    if (duplicate && !(track && duplicate.freestyle)) throw Error(UI.alreadyAdded)
    const id = duplicate?.id || 'my-'+crypto.randomUUID()
    const entry: Song = {
      ...sources, id, fitness, personal:true, freestyle:!track, pending:true, submissionId:crypto.randomUUID(),
      artist:String(meta.artist || (sources.rutube && sources.youtube ? 'YouTube + Rutube' : sources.rutube ? 'Rutube' : 'YouTube')).slice(0,65),
      duration: track ? track.frames.length/track.fps : 0, level:track ? difficulty(track) : 0,
    }
    if (track) await set(id,track)
    if (duplicate) mine.splice(index,1)
    mine.unshift(entry)
    return entry
  })
  const previous = songs.findIndex(s=>s.id===song.id)
  if (previous!==-1) songs.splice(previous,1)
  songs.unshift(song)
  await submit(song).catch(()=>{})
  return {song,warning:issues.join(' ')}
}

export async function removeSong(song: Song) {
  if (!song.personal) return
  await editLibrary(async mine=>{
    const index = mine.findIndex(s=>s.id===song.id && s.submissionId===song.submissionId)
    if (index===-1) return
    await delMany([song.id,'video:'+song.id])
    mine.splice(index,1)
  })
  const index = songs.indexOf(song)
  if (index!==-1) songs.splice(index,1)
}
