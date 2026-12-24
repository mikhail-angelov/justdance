import { existsSync,readFileSync,readdirSync,realpathSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { Song } from '../types.ts'
import type { Database } from './database.ts'
import { versioned } from './video.ts'

export type Paths = {library:string, videos:string, local?:string}
export const safeId = /^[a-zA-Z0-9_-]{1,90}$/
const json = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8'))

export function validSources(s: Pick<Song,'youtube'|'rutube'|'rutubeKey'>) {
  return (s.youtube || s.rutube) &&
    (!s.youtube || typeof s.youtube === 'string' && /^[A-Za-z0-9_-]{11}$/.test(s.youtube)) &&
    (!s.rutube || typeof s.rutube === 'string' && /^[a-f0-9]{32}$/.test(s.rutube)) &&
    (!s.rutubeKey || s.rutube && typeof s.rutubeKey === 'string' && /^[\w-]{1,256}$/.test(s.rutubeKey))
}


export class Catalog {
  private readonly db: Database
  private readonly paths: Paths
  private readonly remoteVideo: boolean
  private cached?: {version:number, expires:number, songs:Song[], files:Set<string>, json:Buffer, gzip:Buffer}

  constructor(db:Database, paths:Paths, remoteVideo:boolean) {
    this.db = db
    this.paths = paths
    this.remoteVideo = remoteVideo
  }

  updateSources(id:string, sources:Partial<Song>) {
    this.db.saveSources(id,sources)
    this.cached = undefined
  }

  private readSongs() {
    const {library,videos} = this.paths
    const all = new Map(json<Song[]>('songs.json').map(s => {
      const file = (s.original ? s.youtube : s.id) + '.mp4'
      if (this.paths.local && existsSync(join(this.paths.local,file))) s.local = '/local/' + file
      return [s.id,s]
    }))
    for (const id of readdirSync(library)) {
      if (!safeId.test(id)) continue
      const dir = join(library,id)
      if (!existsSync(join(dir,'song.json')) || !existsSync(join(dir,'track.json'))) continue
      const song = json<Song>(join(dir,'song.json'))
      if (song.id !== id) continue
      const base = '/library/'+id
      const localVideo = this.paths.local && existsSync(join(dir,'video.mp4'))
      if (localVideo) song.video = base+'/video.mp4'
      if (localVideo || validSources(song)) all.set(id,{...song,base})
    }
    for (const song of this.db.songs()) {
      if (song.trackUrl?.startsWith('/track-assets/')) all.set(song.id,song)
    }
    const manifest = join(videos,'r2.json')
    const mirrors = existsSync(manifest) ? json<Record<string,Song['r2']>>(manifest) : {}
    for (const song of all.values()) {
      const file = join(videos,song.id+'.mp4')
      const path = '/videos/'+song.id+'.mp4'
      song.r2 ??= mirrors[song.id]
      if (!this.remoteVideo && !song.video) song.video = versioned(file,path)
      song.preview ??= versioned(join(videos,'previews',song.id+'.mp4'),'/videos/previews/'+song.id+'.mp4')
      if (song.base) {
        song.coverUrl = versioned(join(library,song.id,'cover.jpg'),song.base+'/cover.jpg')
        song.trackUrl = versioned(join(library,song.id,'track.json'),song.base+'/track.json')
      }
      if (song.video && song.local && existsSync(file) && realpathSync(file) === realpathSync('.'+song.local)) delete song.local
    }
    for (const {id,data} of this.db.sources()) {
      const song = all.get(id)
      if (song) Object.assign(song,data)
    }
    return [...all.values()]
  }

  // Imports run in a separate SQLite process. Its commits change data_version.
  // The TTL also picks up changes to the video manifest and popularity.

  get() {
    const current = this.db.version()
    const {cached} = this
    if (cached && cached.version===current && cached.expires>Date.now()) return cached
    const songs = this.readSongs()
    const files = new Set<string>()
    for (const {trackUrl,coverUrl} of songs) {
      for (const url of [trackUrl,coverUrl]) {
        if (url?.startsWith('/track-assets/')) files.add(url.slice('/track-assets/'.length))
      }
    }
    const published = new Set(songs.map(s=>s.id))
    const popularity = Object.fromEntries(this.db.popularity().filter(r=>published.has(String(r.song))).map(r=>[r.song,r.total]))
    const json = Buffer.from(JSON.stringify({songs,popularity}))
    return this.cached = {version:current,expires:Date.now()+10_000,songs,files,json,gzip:gzipSync(json)}
  }
}
