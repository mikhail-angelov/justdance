// Run over SSH inside the app container after verifying all four objects in R2.
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { Database } from './database.ts'
import type { Song } from '../types.ts'
import { validTrack } from '../track.ts'

const input = JSON.parse(readFileSync(0, 'utf8'))
const song: Song = input.song
const prefix = process.env.R2_PUBLIC_URL?.replace(/\/+$/, '')
const urls = [song.r2?.video, song.r2?.preview, song.coverUrl, song.trackUrl]
if (!prefix || !urls.every(url => url?.startsWith(prefix + '/')) ||
    !/^[a-zA-Z0-9_-]{1,90}$/.test(song.id) || !song.title?.trim()) {
  throw Error('Проверь ID, название и адреса файлов в R2')
}
const builtins: Song[] = JSON.parse(readFileSync('songs.json', 'utf8'))
if (builtins.some(s => s.id === song.id)) throw Error('Этот ID занят встроенным треком')

function asset(url: string, content: string, suffix: string) {
  const body = Buffer.from(content, 'base64')
  if (suffix === '.mp4') {
    const hash = createHash('md5').update(body).digest('hex')
    if (!url.endsWith('?v=' + body.length + '-' + hash)) throw Error('Не совпадает хеш превью')
    return {name:hash + suffix,body}
  }
  const name = createHash('sha256').update(body).digest('hex') + suffix
  if (url !== prefix + '/assets/' + name) throw Error('Не совпадает хеш файла ' + name)
  return {name,body}
}
const cover = asset(song.coverUrl!,input.cover,'.jpg')
const track = asset(song.trackUrl!,input.track,'.bin')
const preview = asset(song.r2!.preview!,input.preview,'.mp4')
if (!validTrack(JSON.parse(track.body.toString()))) throw Error('Некорректная разметка')
song.preview = '/track-assets/' + preview.name
song.coverUrl = '/track-assets/' + cover.name
song.trackUrl = '/track-assets/' + track.name
const db = new Database(process.env.MOVE_DATA!)
try { db.saveTrack(song,[cover,track,preview]) }
finally { db.close() }
