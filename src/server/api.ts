import express, { type Request, type Response, type NextFunction } from 'express'
import type { Song } from '../types.ts'
import { validTrack } from '../track.ts'
import { cacheStatic, serveVideo, versioned } from './video.ts'
import { rateLimit } from 'express-rate-limit'
import { DatabaseSync } from 'node:sqlite'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

declare module 'express-serve-static-core' {
  interface Request {
    sid: string
    admin: boolean
  }
}

const token = () => randomBytes(32).toString('base64url')
const digest = (value: string) => createHash('sha256').update(value).digest()
const safeId = /^[a-zA-Z0-9_-]{1,90}$/
const submissionBudget = 512 * 1024 ** 2
const databaseBudget = 1024 ** 3
const json = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8'))
const limit = (max: number, minutes: number) => rateLimit({ windowMs: minutes*60000, limit: max, legacyHeaders: false,
  message: {error:'Слишком много запросов. Попробуй позже.'} })

function validSources(s: Pick<Song,'youtube'|'rutube'|'rutubeKey'>) {
  return (s.youtube || s.rutube) &&
    (!s.youtube || typeof s.youtube === 'string' && /^[A-Za-z0-9_-]{11}$/.test(s.youtube)) &&
    (!s.rutube || typeof s.rutube === 'string' && /^[a-f0-9]{32}$/.test(s.rutube)) &&
    (!s.rutubeKey || s.rutube && typeof s.rutubeKey === 'string' && /^[\w-]{1,256}$/.test(s.rutubeKey))
}

export function createApi(assets = 'public') {
  const app = express()
  app.disable('x-powered-by')
  app.use((_req,res,next)=>{
    res.set('Content-Security-Policy',"frame-ancestors 'none'")
    res.set('X-Content-Type-Options','nosniff')
    next()
  })
  const root = process.env.MOVE_DATA || join(homedir(), '.local/share/move-party')
  const library = join(root, 'library')
  const videos = join(root, 'videos')
  mkdirSync(library, {recursive:true, mode:0o700})
  mkdirSync(videos, {recursive:true, mode:0o700})
  let password = process.env.ADMIN_PASSWORD
  if (password === undefined && process.env.NODE_ENV !== 'production') {
    const file = join(root, 'admin-password')
    if (!existsSync(file)) writeFileSync(file, token()+'\n', {mode:0o600, flag:'wx'})
    password = readFileSync(file,'utf8').trim()
  }
  if (!password || password.length < 16) throw Error('Admin password must contain at least 16 characters')
  const adminId = (secret: string) => createHmac('sha256',password).update(secret).digest('hex')
  const db = new DatabaseSync(join(root, 'move.sqlite'))
  const pageSize = Number(db.prepare('PRAGMA page_size').get()!.page_size)
  db.exec(`PRAGMA max_page_count=${Math.floor(databaseBudget/pageSize)};
    PRAGMA journal_mode=WAL;
    PRAGMA journal_size_limit=16777216;
    CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, expires INTEGER NOT NULL, admin INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS submissions (id INTEGER PRIMARY KEY, session TEXT, created TEXT DEFAULT CURRENT_TIMESTAMP,
      song TEXT NOT NULL, track TEXT, status TEXT DEFAULT 'new');
    CREATE TABLE IF NOT EXISTS support (id INTEGER PRIMARY KEY AUTOINCREMENT, created TEXT DEFAULT CURRENT_TIMESTAMP,
      email TEXT NOT NULL, message TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS events (song TEXT, session TEXT, action TEXT, created TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE INDEX IF NOT EXISTS song_events ON events(song,action);
    CREATE TABLE IF NOT EXISTS sources (id TEXT PRIMARY KEY, data TEXT NOT NULL);`)
  db.prepare('DELETE FROM sessions WHERE expires<=? OR admin=0').run(Date.now())

  function songs() {
    const all = new Map(json<Song[]>('songs.json').map(s => {
      const file = (s.original ? s.youtube : s.id) + '.mp4'
      if (existsSync(join('local',file))) s.local = '/local/' + file
      return [s.id,s]
    }))
    for (const id of readdirSync(library)) {
      if (!safeId.test(id)) continue
      const dir = join(library,id)
      if (!existsSync(join(dir,'song.json')) || !existsSync(join(dir,'track.json'))) continue
      const song = json<Song>(join(dir,'song.json'))
      if (song.id === id && validSources(song)) all.set(id,{...song,base:'/library/'+id})
    }
    for (const {id,data} of db.prepare('SELECT * FROM sources').all()) {
      const song = all.get(String(id))
      if (song) Object.assign(song, JSON.parse(String(data)))
    }
    const manifest = join(videos,'r2.json')
    const mirrors = existsSync(manifest) ? json<Record<string,Song['r2']>>(manifest) : {}
    for (const song of all.values()) {
      const file = join(videos,song.id+'.mp4')
      song.video = versioned(file,'/videos/'+song.id+'.mp4')
      const mirror = mirrors[song.id]
      const bytes = mirror?.video.match(/^https:\/\/[\w.-]+\/videos\/[^?#]+\.mp4\?v=(\d+)-[a-f0-9]{32}$/)?.[1]
      song.r2 = bytes && (!song.video || song.video.includes('?v='+bytes+'-')) ? mirror : undefined
      song.preview = versioned(join(videos,'previews',song.id+'.mp4'),'/videos/previews/'+song.id+'.mp4')
      song.coverUrl = song.base
        ? versioned(join(library,song.id,'cover.jpg'),song.base+'/cover.jpg')
        : versioned(join(assets,song.id+'.jpg'),'/'+song.id+'.jpg')
      song.trackUrl = song.base
        ? versioned(join(library,song.id,'track.json'),song.base+'/track.json')
        : versioned(join(assets,song.id+'.json'),'/'+song.id+'.json')
      if (song.video && song.local && realpathSync(file) === realpathSync('.'+song.local)) delete song.local
    }
    return [...all.values()]
  }

  app.use('/library', express.static(library, {index:false, fallthrough:false,setHeaders:cacheStatic}))
  app.use('/videos/previews', express.static(join(videos,'previews'), {index:false,fallthrough:false,setHeaders:cacheStatic}))
  app.get('/videos/:id.mp4',serveVideo(videos))
  const api = express.Router()
  app.use('/api',api)
  api.use((_req,res,next)=>{
    res.set('Cache-Control','no-store')
    next()
  })
  api.get('/health', (req,res)=>{
    db.prepare('SELECT 1').get()
    res.sendStatus(204)
  })
  if (process.env.BEHIND_PROXY === '1') app.set('trust proxy',1)
  const sessionTime = 365*86400000
  function remember(req: Request,res: Response,secret: string) {
    res.cookie('move_sid', secret, {httpOnly:true,secure:req.secure || process.env.NODE_ENV==='production',
      sameSite:'lax',maxAge:sessionTime})
  }
  api.use((req,res,next)=>{
    if (req.method !== 'GET' && (!req.is('application/json') || (req.headers.origin &&
        req.headers.origin !== req.protocol+'://'+req.headers.host))) return res.sendStatus(403)
    const cookie = req.headers.cookie?.match(/(?:^|; *)move_sid=([a-zA-Z0-9_-]{43})(?:;|$)/)?.[1]
    // Guest cookies identify analytics only. Only admin logins need a stored session.
    const secret = cookie || token()
    if (!cookie && req.path!=='/admin/login') remember(req,res,secret)
    const id = adminId(secret)
    const row = cookie && db.prepare('SELECT expires FROM sessions WHERE id=? AND admin=1 AND expires>?').get(id,Date.now())
    req.admin = !!row
    req.sid = row ? id : digest(secret).toString('hex')
    if (row && Number(row.expires)-Date.now() < sessionTime/2) {
      db.prepare('UPDATE sessions SET expires=? WHERE id=?').run(Date.now()+sessionTime,id)
      remember(req,res,secret)
    }
    next()
  })
  api.get('/catalog',(req,res)=>{
    const popular = db.prepare("SELECT song,count(*) AS total FROM events WHERE action='start' GROUP BY song").all()
    const catalog = songs()
    const published = new Set(catalog.map(s=>s.id))
    res.json({songs:catalog, popularity:Object.fromEntries(popular.filter(r=>published.has(String(r.song)))
      .map(r=>[r.song,r.total]))})
  })
  api.post('/events',limit(150,5),express.json({limit:'1kb'}),(req,res)=>{
    const {id, action} = req.body
    if (typeof id !== 'string' || !safeId.test(id) || !['start','finish','preview','interrupted','untracked','failed','exit','pagehide'].includes(action)) return res.sendStatus(400)
    const result = db.prepare('INSERT INTO events(song,session,action) VALUES (?,?,?)').run(id,req.sid,action)
    if (Number(result.lastInsertRowid) % 1000 === 0) {
      db.exec('DELETE FROM events WHERE rowid <= (SELECT rowid FROM events ORDER BY rowid DESC LIMIT 1 OFFSET 100000)')
    }
    res.sendStatus(204)
  })
  api.post('/submissions',limit(20,30),express.json({limit:'8mb'}),(req,res)=>{
    const {song,track} = req.body
    const metadata = JSON.stringify(song)
    if (!song || !validSources(song) || typeof song.title !== 'string' || !song.title.trim() ||
        metadata.length>1500 || (track != null && !validTrack(track))) {
      return res.status(400).json({error:'Проверь ссылку, название и файл движений.'})
    }
    const motion = track ? JSON.stringify({fps:track.fps,frames:track.frames,extras:track.extras}) : null
    const usage = db.prepare(`SELECT count(*) FILTER (WHERE status!='rejected') AS entries,
      coalesce(sum(octet_length(song) + coalesce(octet_length(track),0)),0) AS bytes
      FROM submissions`).get()!
    if (Number(usage.entries)>=500 || Number(usage.bytes)+Buffer.byteLength(metadata)+Buffer.byteLength(motion || '')>submissionBudget) {
      return res.status(507).json({error:'Очередь заявок заполнена. Попробуй позже.'})
    }
    db.prepare('INSERT INTO submissions(session,song,track) VALUES (?,?,?)').run(req.sid,metadata,motion)
    res.sendStatus(201)
  })
  api.post('/support',limit(5,15),express.json({limit:'16kb'}),(req,res)=>{
    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : ''
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : ''
    if (email.length>254 || !/^[^\s@<>]+@[^\s@<>.]+(?:\.[^\s@<>.]+)+$/.test(email)) {
      return res.status(400).json({error:'Проверь адрес электронной почты.'})
    }
    if (!message || message.length>2000 || message.includes('\0')) {
      return res.status(400).json({error:'Напиши сообщение до 2000 символов.'})
    }
    if (Number(db.prepare('SELECT count(*) AS total FROM support').get()!.total)>=500) {
      return res.status(507).json({error:'Входящие заполнены. Попробуй позже.'})
    }
    db.prepare('INSERT INTO support(email,message) VALUES (?,?)').run(email,message)
    res.sendStatus(201)
  })
  api.use('/admin',express.json({limit:'4kb'}))
  api.post('/admin/login',limit(8,15),(req,res)=>{
    if (typeof req.body.password !== 'string' || !timingSafeEqual(digest(req.body.password),digest(password))) {
      return res.status(401).json({error:'Неверный пароль'})
    }
    const secret = token()
    db.prepare('DELETE FROM sessions WHERE id=? OR expires<=?').run(req.sid,Date.now())
    db.prepare('INSERT INTO sessions VALUES (?,?,1)').run(adminId(secret),Date.now()+sessionTime)
    remember(req,res,secret)
    res.sendStatus(204)
  })
  api.use('/admin',(req,res,next)=>req.admin ? next() : res.sendStatus(401))
  api.post('/admin/logout',(req,res)=>{
    db.prepare('DELETE FROM sessions WHERE id=?').run(req.sid)
    res.clearCookie('move_sid')
    res.sendStatus(204)
  })
  api.get('/admin/review',(req,res)=>{
    const rows = db.prepare("SELECT id,song,status,created,track IS NOT NULL AS processed FROM submissions ORDER BY status='rejected',id DESC LIMIT 1000").all()
    const stats = db.prepare("SELECT song, sum(action='start') starts, sum(action='finish') finishes, sum(action='preview') previews, count(distinct session) visitors FROM events GROUP BY song ORDER BY starts DESC LIMIT 100").all()
    const messages = db.prepare('SELECT id,created,email,message FROM support ORDER BY id DESC').all()
    res.json({rows:rows.map(r=>({...r,song:JSON.parse(String(r.song))})),stats,songs:songs(),messages})
  })
  api.post('/admin/support/delete',(req,res)=>{
    const id = req.body?.id
    if (!Number.isSafeInteger(id)) return res.sendStatus(400)
    db.prepare('DELETE FROM support WHERE id=?').run(id)
    res.sendStatus(204)
  })
  api.get('/admin/file/:id',(req,res)=>{
    const data=db.prepare('SELECT song,track FROM submissions WHERE id=?').get(Number(req.params.id))
    if (!data) return res.sendStatus(404)
    res.attachment('move-'+Number(req.params.id)+'.json').json({song:JSON.parse(String(data.song)),track:JSON.parse(String(data.track))})
  })
  api.post('/admin/status',(req,res)=>{
    const {id,status}=req.body
    if (!Number.isInteger(id) || !['new','accepted','rejected'].includes(status)) return res.sendStatus(400)
    if (status!=='rejected' && db.prepare(`SELECT id FROM submissions WHERE id=? AND status='rejected'
      AND (SELECT count(*) FROM submissions WHERE status!='rejected')>=500`).get(id)) {
      return res.status(507).json({error:'Сначала освободи место в очереди заявок.'})
    }
    db.prepare("UPDATE submissions SET status=?, track=CASE WHEN ?='rejected' THEN NULL ELSE track END WHERE id=?")
      .run(status,status,id)
    if (status==='rejected') {
      db.exec("DELETE FROM submissions WHERE status='rejected' AND id NOT IN (SELECT id FROM submissions WHERE status='rejected' ORDER BY id DESC LIMIT 500)")
    }
    res.sendStatus(204)
  })
  api.post('/admin/sources',(req,res)=>{
    const {id,youtube,rutube,rutubeKey,start,rutubeStart}=req.body
    if (!songs().some(s=>s.id===id) || !validSources(req.body) ||
        ![start,rutubeStart].every(n=>Number.isFinite(n) && n>=0 && n<=86400)) return res.sendStatus(400)
    db.prepare('INSERT OR REPLACE INTO sources VALUES (?,?)').run(id,JSON.stringify({youtube,rutube,rutubeKey,start,rutubeStart}))
    res.sendStatus(204)
  })
  api.use((req,res)=>res.sendStatus(404))
  api.use((error: {status?: number},_req: Request,res: Response,_next: NextFunction)=>
    res.status(error.status || 500).json({error:'Не удалось обработать запрос'}))
  return app
}
