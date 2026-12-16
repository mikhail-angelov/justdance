import type { Song, Track } from '../types'
import { validTrack } from '../track'
import { get, set, del } from 'idb-keyval'
import presets from '../../songs.json'
import { difficulty } from './difficulty'
import { verifySources } from './sources'

export const assetOrigin = document.documentElement.dataset.assets || ''
const hashes: Record<string,string> = import.meta.env.VITE_TRACK_HASHES

export function trackAsset(song: Song, ext: 'jpg' | 'json') {
  const hash = hashes[song.id+'.'+ext]
  if (assetOrigin && !song.personal && !song.base && hash) {
    return assetOrigin+'/assets/'+hash+(ext === 'jpg' ? '.jpg' : '.bin')
  }
}

// Keep the predictable MP4 paths even when the catalog request fails.
const bundled = presets.map(song=>({...song,video:'/videos/'+song.id+'.mp4'}))
export const songs: Song[] = [...bundled]
export const popularity: Record<string,number> = {}
const localKey = 'move.mySongs'
export function read<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback } catch { return fallback }
}
const mine = read<Song[]>(localKey,[])
const recent = read<Record<string,number>>('move.recent',{})
export function lastPlay(s: Song) { return recent[s.id] ?? 0 }

export function providerID(raw: string, kind: 'youtube'|'rutube') {
  if (!raw.trim()) return ''
  let url
  try { url = new URL(raw.trim()) } catch { throw Error('Вставь полную ссылку с https://') }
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
  throw Error('Проверь ссылку на ' + (kind === 'youtube' ? 'YouTube' : 'Rutube'))
}

export function parseRutube(raw: string) {
  const rutube = providerID(raw,'rutube')
  if (!rutube) return {rutube:'',rutubeKey:''}
  const url = new URL(raw)
  const rutubeKey = url.searchParams.get('p') || ''
  if ((url.pathname.includes('/private/') || rutubeKey) && !/^[\w-]{1,256}$/.test(rutubeKey)) {
    throw Error('Для приватного видео нужна полная ссылка Rutube с параметром p')
  }
  return {rutube,rutubeKey}
}

export function rutubeLink(song: Pick<Song,'rutube'|'rutubeKey'>) {
  if (!song.rutube) return ''
  return song.rutubeKey
    ? 'https://rutube.ru/video/private/'+song.rutube+'/?p='+encodeURIComponent(song.rutubeKey)
    : 'https://rutube.ru/video/'+song.rutube+'/'
}

export async function post(url: string, body: unknown) {
  const r = await fetch('/api/'+url,{method:'POST',keepalive:url==='events',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  if (!r.ok) {
    const data = await r.json().catch(()=>({}))
    throw Error(data.error || 'Сервер недоступен')
  }
}
export function event(song: Song, action: 'start'|'preview'|'finish'|'interrupted'|'untracked'|'failed'|'exit'|'pagehide') {
  if (action === 'start' || action === 'preview') {
    recent[song.id] = Date.now()
    try { localStorage.setItem('move.recent',JSON.stringify(recent)) } catch {}
  }
  if (action === 'start') popularity[song.id] = (popularity[song.id] || 0)+1
  void post('events',{id:song.id,action}).catch(()=>{})
}

async function submit(song: Song) {
  const track = song.freestyle ? undefined : await get(song.id)
  await post('submissions',{song,track})
  song.pending = false
  localStorage.setItem(localKey,JSON.stringify(mine))
}
export async function refresh() {
  let shared: Song[] = bundled
  let issue = ''
  try {
    const response = await fetch('/api/catalog',{signal:AbortSignal.timeout(6000)})
    if (!response.ok) throw Error('HTTP '+response.status)
    const data = await response.json()
    if (!Array.isArray(data.songs) || !data.songs.length) throw Error('пустой ответ')
    shared = data.songs
    Object.assign(popularity,data.popularity)
  } catch (error) {
    const cause = error instanceof TypeError ? 'ошибка сети' : error instanceof SyntaxError ? 'неверный ответ' :
      error instanceof DOMException ? 'истекло время ожидания' : (error as Error).message
    issue = 'Каталог не загрузился ('+cause+'). Показываем встроенные треки. Сначала попробуем MP4 с сервера.'
  }
  for (const song of mine.filter(s=>s.pending)) void submit(song).catch(()=>{})
  const personal = mine.filter(m=>!shared.some(s=>
    s.id===m.id || (m.youtube && m.youtube===s.youtube) || (m.rutube && m.rutube===s.rutube)))
  songs.splice(0,songs.length,...personal,...shared)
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
    if (!track) throw Error('Нет дорожки движений')
    return track
  }
  const url = song.trackUrl || (song.base ? song.base+'/track.json' : '/'+song.id+'.json')
  const key = 'track:'+song.id
  if (song.trackUrl) {
    const saved = await get<{url:string,track:Track}>(key).catch(()=>undefined)
    if (saved?.url === url) return saved.track
  }
  const mirror = trackAsset(song,'json')
  const track = mirror
    ? await fetchTrack(mirror,5000).catch(()=>fetchTrack(url,30000))
    : await fetchTrack(url,30000)
  if (song.trackUrl) void set(key,{url,track}).catch(()=>{})
  return track
}

function parseLink(raw: string) {
  let url: URL
  try { url = new URL(raw) } catch { throw Error('Вставь ссылку YouTube или Rutube с https://') }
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

export async function addSong(form: HTMLFormElement) {
  const fields = new FormData(form)
  const title = String(fields.get('title') || '').trim().slice(0,70)
  if (!title) throw Error('Укажи название трека.')
  const file = fields.get('file') as File
  let track: Track | undefined
  let meta: Partial<Song> = {}
  if (file.name) {
    if (file.size > 7_900_000) throw Error('Файл должен быть меньше 7,9 МБ')
    let data
    try { data = JSON.parse(await file.text()) } catch { throw Error('Нужен JSON с движениями') }
    meta = data.song || {}
    track = data.track || data
    if (!validTrack(track)) throw Error('Проверь частоту кадров и координаты 12 суставов. Нужна хотя бы одна распознанная поза.')
  }
  let youtube = '', rutube = '', rutubeKey = ''
  const issues: string[] = []
  for (const [field,label] of [['url','Первая ссылка'],['mirror','Вторая ссылка']]) {
    const raw = String(fields.get(field) || '').trim()
    if (!raw) continue
    try {
      const link = parseLink(raw)
      if ('youtube' in link) {
        if (youtube) throw Error('YouTube уже указан.')
        youtube = link.youtube
      } else {
        if (rutube) throw Error('Rutube уже указан.')
        rutube = link.rutube
        rutubeKey = link.rutubeKey
      }
    } catch (error) {
      issues.push(label+' — '+(error as Error).message)
    }
  }
  if (meta.youtube && !/^[\w-]{11}$/.test(meta.youtube) || meta.rutube && !/^[a-f0-9]{32}$/.test(meta.rutube))
    throw Error('Проверь ссылки в файле движений.')
  if (youtube && meta.youtube && youtube !== meta.youtube)
    throw Error('YouTube ID в ссылке и в файле движений не совпадают')
  if (rutube && meta.rutube && rutube !== meta.rutube)
    throw Error('Rutube ID в ссылке и в файле движений не совпадают')
  youtube ||= meta.youtube || ''
  if (!rutube && meta.rutube) ({rutube,rutubeKey} = parseRutube(rutubeLink(meta)))
  if (!youtube && !rutube) throw Error(issues.join(' ') || 'Добавь хотя бы одну ссылку на YouTube или Rutube.')
  const start = Number(fields.get('start') || meta.start || 0)
  const rutubeStart = Number(fields.get('rutubeStart') || meta.rutubeStart || start)
  if (![start,rutubeStart].every(n=>Number.isFinite(n)&&n>=0&&n<=86400)) throw Error('Проверь время старта')
  const sources = {title,youtube,rutube,rutubeKey,start,rutubeStart}
  try {
    const skipped = await verifySources(form,sources)
    if (skipped==='YouTube') sources.youtube = ''
    if (skipped==='Rutube') sources.rutube = sources.rutubeKey = ''
    if (skipped) issues.push('Ссылка на '+skipped+' не прошла проверку.')
  } catch (error) {
    if (!issues.length || (error as Error).name==='AbortError') throw error
    throw Error(issues.join(' ')+' '+(error as Error).message)
  }
  const duplicate = songs.find(s=>(sources.youtube && s.youtube===sources.youtube)||(sources.rutube && s.rutube===sources.rutube))
  if (duplicate && !(track && duplicate.freestyle)) throw Error('Трек уже есть в каталоге')
  const id = duplicate?.id || 'my-'+crypto.randomUUID()
  const song: Song = {
    ...sources, id, personal:true, freestyle:!track, pending:true,
    artist:String(meta.artist || (sources.rutube && sources.youtube ? 'YouTube + Rutube' : sources.rutube ? 'Rutube' : 'YouTube')).slice(0,65),
    duration: track ? track.frames.length/track.fps : 0, level:track ? difficulty(track) : 0,
  }
  if (track) await set(id,track)
  if (duplicate) {
    mine.splice(mine.indexOf(duplicate),1)
    songs.splice(songs.indexOf(duplicate),1)
  }
  mine.unshift(song)
  songs.unshift(song)
  localStorage.setItem(localKey,JSON.stringify(mine))
  await submit(song).catch(()=>{})
  return {song,warning:issues.join(' ')}
}

export async function removeSong(song: Song) {
  if (!song.personal) return
  await del(song.id)
  mine.splice(mine.indexOf(song),1)
  songs.splice(songs.indexOf(song),1)
  localStorage.setItem(localKey,JSON.stringify(mine))
}
