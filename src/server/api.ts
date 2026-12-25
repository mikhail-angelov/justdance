import express, { type Request, type Response, type RequestHandler, type NextFunction } from 'express'
import { safeId, validSources, type Catalog, type Paths } from './catalog.ts'
import { adminLifetime, type Database } from './database.ts'
import type { R2 } from './r2.ts'
import { validTrack } from '../track.ts'
import { cacheStatic, serveVideo } from './video.ts'
import { rateLimit } from 'express-rate-limit'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'
import { board, flaggedName, validName } from './scores.ts'

declare module 'express-serve-static-core' {
  interface Request {
    sid: string
  }
}

const json = (limit:string) => express.json({limit,inflate:false})
const token = () => randomBytes(32).toString('base64url')
const digest = (value: string) => createHash('sha256').update(value).digest()
function logRequest(req:Request,res:Response) {
  const start = performance.now()
  const id = req.get('X-Request-Id')
  const request_id = id && /^[a-f0-9-]{36}$/.test(id) ? id : undefined
  res.once('close',()=>{
    // Only route templates and a weekly pseudonym leave the request.
    const week = Math.floor(Date.now()/(7*86400000))
    const session_tag = req.sid && createHmac('sha256',req.sid).update('logs:'+week).digest('hex').slice(0,16)
    console.info(JSON.stringify({event:'api',request_id,session_tag,method:req.method,
      route:req.route?.path,status:res.writableFinished ? res.statusCode : 499,
      duration_ms:Math.round(performance.now()-start)}))
  })
  res.locals.request_id = request_id
}

type Dependencies = {
  db:Database, catalog:Catalog, r2:R2, paths:Paths,
  password:string, production:boolean, domains:string[]
}

export function createApi({db,catalog,r2,paths,password,production,domains}: Dependencies) {
  const {library,videos} = paths
  const app = express()
  app.disable('x-powered-by')
  if (production) app.set('trust proxy',1)
  const limit = (max:number, minutes:number):RequestHandler => production ? rateLimit({
    windowMs:minutes*60000, limit:max, legacyHeaders:false, standardHeaders:'draft-8',
    message:{error:'rateLimit'}
  }) : (_req,_res,next)=>next()
  app.use((req,res,next)=>{
    res.set('Content-Security-Policy',"frame-ancestors 'none'")
    res.set('X-Content-Type-Options','nosniff')
    if ((req.method==='GET' || req.method==='HEAD') &&
        (req.headers['transfer-encoding'] || Number(req.headers['content-length'])>0)) return res.sendStatus(400)
    next()
  })
  const adminId = (secret: string) => createHmac('sha256',password).update(secret).digest('hex')

  app.get('/track-assets/:name', (req,res)=>{
    const name = req.params.name
    const body = db.asset(name)
    if (!body) {
      // Built-in tracks have only an R2 object ID. Imported tracks also have a SQLite copy.
      if (r2.origin && catalog.get().files.has(name)) return res.redirect(307,r2.origin+'/assets/'+name)
      return res.sendStatus(404)
    }
    res.set('Cache-Control','public, max-age=31536000, immutable')
    if (name.endsWith('.mp4')) {
      res.type('video/mp4').set('Accept-Ranges','bytes')
      const range = req.range(body.length)
      if (range === -1) return res.status(416).set('Content-Range','bytes */'+body.length).end()
      if (Array.isArray(range) && range.length === 1) {
        const {start,end} = range[0]
        return res.status(206).set('Content-Range',`bytes ${start}-${end}/${body.length}`).send(body.subarray(start,end+1))
      }
    } else res.type(name.endsWith('.jpg') ? 'image/jpeg' : 'application/json')
    res.send(body)
  })
  app.use('/library', express.static(library, {index:false, fallthrough:false,setHeaders:cacheStatic}))
  app.use('/videos/previews', express.static(join(videos,'previews'), {index:false,fallthrough:false,setHeaders:cacheStatic}))
  if (!r2.origin) app.get('/videos/:id.mp4',serveVideo(videos))
  else app.get('/videos/:id.mp4',(req,res)=>{
    const url = catalog.get().songs.find(song=>song.id===req.params.id)?.r2?.video
    if (!url) return res.sendStatus(404)
    res.redirect(307,url)
  })
  const api = express.Router()
  app.use('/api',api)
  api.use((_req,res,next)=>{
    res.set('Cache-Control','no-store')
    next()
  })
  api.get('/health', (req,res)=>{
    db.check()
    res.sendStatus(204)
  })
  const cookieOptions = {httpOnly:true,secure:production,sameSite:'lax',path:'/api/admin'} as const
  const adminSession = (req:Request) => {
    const secret = req.headers.cookie?.match(/(?:^|; *)move_admin=([a-zA-Z0-9_-]{43})(?:;|$)/)?.[1]
    return secret ? adminId(secret) : ''
  }
  api.use((req,res,next)=>{
    const cookie = req.headers.cookie?.match(/(?:^|; *)move_sid=([a-zA-Z0-9_-]{43})(?:;|$)/)?.[1]
    if (cookie) req.sid = digest(cookie).toString('hex')
    if (production) logRequest(req,res)
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const host = req.headers.host?.toLowerCase()
      if (!host || req.headers.origin !== req.protocol+'://'+host ||
          (production && (!req.secure || !domains.includes(host)))) return res.sendStatus(403)
      if (!req.is('application/json')) return res.sendStatus(415)
    }
    next()
  })
  api.get('/fitness/rest',(req,res)=>{
    const link = r2.restVideo(req.query.public==='1')
    if (!link) return res.sendStatus(404)
    res.status(307).location(link).end()
  })
  api.get('/r2/:hash',(req,res)=>{
    const hash = req.params.hash
    if (!/^[a-f0-9]{32}$/.test(hash)) return res.sendStatus(404)
    const video = catalog.get().songs.find(s=>s.r2?.video.endsWith('-'+hash))?.r2?.video
    if (!video) return res.sendStatus(404)
    const link = r2.signVideo(video)
    if (!link) return res.sendStatus(503)
    res.redirect(307,link)
  })
  api.get('/r2/assets/:name',(req,res)=>{
    const {name} = req.params
    if (!catalog.get().files.has(name)) return res.sendStatus(404)
    const link = r2.signAsset(name)
    if (!link) return res.sendStatus(503)
    // Signed URLs have at least one hour left when issued. Reuse cover redirects across reloads.
    if (name.endsWith('.jpg')) res.set('Cache-Control','private, max-age=1800, immutable')
    res.status(307).location(link).end()
  })
  api.get('/r2/hls/:id',(req,res)=>{
    const master = catalog.get().songs.find(s=>s.id===req.params.id)?.hls
    const links = master && r2.signHls(master)
    if (!links) return res.sendStatus(404)
    res.json(links)
  })
  api.use((req,res,next)=>{
    if (!req.sid && req.path!=='/admin/login') {
      const secret = token()
      req.sid = digest(secret).toString('hex')
      res.cookie('move_sid',secret,{httpOnly:true,secure:production || req.secure,sameSite:'lax',maxAge:365*86400000})
    }
    next()
  })
  api.get('/catalog',(req,res)=>{
    const {json,gzip} = catalog.get()
    res.set('Cache-Control','private, no-cache').vary('Accept-Encoding').type('application/json')
    if (req.acceptsEncodings('gzip','identity')==='gzip') return res.set('Content-Encoding','gzip').send(gzip)
    res.send(json)
  })
  api.use('/scores',limit(90,5),json('1kb'),(req,res,next)=>{
    const keys = req.body?.keys ?? []
    if (!Array.isArray(keys) || keys.length>2 || keys.some(k=>k!==null &&
        (typeof k!=='string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(k)))) {
      return res.status(400).json({error:'badRequest'})
    }
    res.locals.players = keys.map(k=>k && digest(k))
    next()
  })
  api.post('/scores/board',(req,res)=>{
    const {id} = req.body ?? {}
    const songs = catalog.get().songs.filter(song=>song.duration>0)
    if (id!==undefined) {
      const song = songs.find(s=>s.id===id)
      if (!song) return res.sendStatus(404)
      const players:(Buffer|null)[] = res.locals.players
      const pending = players.map(player=>player ? db.pendingScore(id,player) : 0)
      return res.json({...board(song,db.highScores(id),players),pending})
    }
    const scores = new Map<string,ReturnType<typeof db.highScores>>()
    for (const row of db.highScores()) {
      if (!scores.has(row.song)) scores.set(row.song,[])
      scores.get(row.song)!.push(row)
    }
    res.json(Object.fromEntries(songs.map(song=>[song.id,
      board(song,scores.get(song.id) ?? [],res.locals.players).summary])))
  })
  api.post('/scores',limit(20,5),(req,res)=>{
    const {id,slot,points} = req.body ?? {}
    const name = typeof req.body?.name==='string' ? req.body.name.trim() : ''
    const song = catalog.get().songs.find(s=>s.id===id)
    const players = res.locals.players
    if (!song || (slot!==0 && slot!==1) || !players[slot] || !Number.isSafeInteger(points) ||
        points<=0 || points>Math.floor(song.duration*2)*100) return res.status(400).json({error:'badRequest'})
    if (!validName(name)) return res.status(400).json({error:'invalidName'})
    if (!db.completedDance(song.id,req.sid,points)) return res.status(403).json({error:'unconfirmedDance'})
    const {rows,summary} = board(song,db.highScores(id),players)
    if (points<summary.cutoff || rows.some(row=>row.slot===slot && row.points>=points)) {
      return res.status(409).json({error:'scoreChanged'})
    }
    const result = db.queueScore(id,players[slot],name,points)
    if (result==='full') return res.status(507).json({error:'scoreUnavailable'})
    if (result==='lower') return res.status(409).json({error:'scoreChanged'})
    res.sendStatus(202)
  })
  const catalogSong = (id:unknown) => typeof id==='string' && safeId.test(id) &&
    catalog.get().songs.some(song=>song.id===id)
  api.post('/media',limit(120,5),json('1kb'),(req,res)=>{
    const {id,kind,offset,status,retries,position,buffer,ready,code,waitMs} = req.body ?? {}
    if (!catalogSong(id) ||
        !['preload','hit','received','cache-error','resume','s3','timeout','error','stalled','playing','retry','exhausted'].includes(kind) ||
        ![offset,status,retries,position,buffer,ready,code,waitMs].every(n=>Number.isFinite(n) && n>=0)) {
      return res.sendStatus(400)
    }
    console.info(JSON.stringify({event:'media',request_id:res.locals.request_id,id,kind,offset,status,retries,position,buffer,ready,code,waitMs}))
    res.sendStatus(204)
  })
  api.post('/events',limit(150,5),json('1kb'),(req,res)=>{
    const {id, action} = req.body ?? {}
    if (typeof id !== 'string' || !safeId.test(id) || !['start','finish','preview','interrupted','untracked','failed','exit','pagehide'].includes(action)) return res.sendStatus(400)
    const personal = /^my-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)
    if (!personal && !catalogSong(id)) return res.sendStatus(400)
    db.event(personal ? '@personal' : id,req.sid,action)
    res.sendStatus(204)
  })
  let uploads = 0
  const reserveUpload:RequestHandler = (_req,res,next)=>{
    if (uploads>=2) return res.set('Retry-After','5').sendStatus(503)
    uploads++
    // close fires once both for completed responses and for disconnected clients.
    res.once('close',()=>{ uploads-- })
    next()
  }
  api.post('/submissions',limit(20,30),reserveUpload,json('8mb'),(req,res)=>{
    const {song,track} = req.body ?? {}
    const metadata = JSON.stringify(song)
    if (!song || typeof song.submissionId !== 'string' || !safeId.test(song.submissionId) ||
        !validSources(song) || typeof song.title !== 'string' || !song.title.trim() ||
        metadata.length>1500 || (track != null && !validTrack(track))) {
      return res.status(400).json({error:'invalidSubmission'})
    }
    const result = db.submit(req.sid,song,track)
    if (result==='full') return res.status(507).json({error:'fullQueue'})
    res.sendStatus(result==='duplicate' ? 200 : 201)
  })
  api.post('/support',limit(5,15),json('16kb'),(req,res)=>{
    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : ''
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : ''
    if (email.length>254 || !/^[^\s@<>]+@[^\s@<>.]+(?:\.[^\s@<>.]+)+$/.test(email)) {
      return res.status(400).json({error:'invalidEmail'})
    }
    if (!message || message.length>2000 || message.includes('\0')) {
      return res.status(400).json({error:'invalidMessage'})
    }
    if (!db.support(email,message)) return res.status(507).json({error:'fullInbox'})
    res.sendStatus(201)
  })
  const adminJson = json('4kb')
  api.post('/admin/login',limit(8,15),adminJson,(req,res)=>{
    if (typeof req.body?.password !== 'string' || !timingSafeEqual(digest(req.body.password),digest(password))) {
      return res.status(401).json({error:'badPassword'})
    }
    const secret = token()
    db.login(adminSession(req),adminId(secret))
    res.cookie('move_admin',secret,{...cookieOptions,maxAge:adminLifetime})
    res.sendStatus(204)
  })
  api.use('/admin',(req,res,next)=>{
    const session = adminSession(req)
    if (!session || !db.authorizeAdmin(session)) return res.sendStatus(401)
    next()
  },adminJson)
  api.post('/admin/logout',(req,res)=>{
    db.logout(adminSession(req))
    res.clearCookie('move_admin',cookieOptions)
    res.sendStatus(204)
  })
  api.get('/admin/review',(req,res)=>{
    const {scores,...review} = db.review()
    res.json({...review,songs:catalog.get().songs,scores:scores.map(score=>({
      ...score,flagged:flaggedName(String(score.name))
    }))})
  })
  api.post('/admin/scores',(req,res)=>{
    const {id,approve} = req.body ?? {}
    if (!Number.isSafeInteger(id) || typeof approve!=='boolean') return res.sendStatus(400)
    if (!db.moderateScore(id,approve)) return res.status(409).json({error:'reviewChanged'})
    res.sendStatus(204)
  })
  api.post('/admin/support/delete',(req,res)=>{
    const id = req.body?.id
    if (!Number.isSafeInteger(id)) return res.sendStatus(400)
    db.deleteMessage(id)
    res.sendStatus(204)
  })
  api.get('/admin/file/:id',(req,res)=>{
    const id = Number(req.params.id)
    if (!Number.isSafeInteger(id)) return res.sendStatus(404)
    const data = db.submission(id)
    if (!data) return res.sendStatus(404)
    res.attachment('move-'+id+'.json').json(data)
  })
  api.post('/admin/status',(req,res)=>{
    const {id,status}=req.body
    if (!Number.isInteger(id) || !['new','accepted','rejected'].includes(status)) return res.sendStatus(400)
    if (!db.setStatus(id,status)) return res.status(507).json({error:'clearQueue'})
    res.sendStatus(204)
  })
  api.post('/admin/sources',(req,res)=>{
    const {id,youtube,rutube,rutubeKey,start,rutubeStart}=req.body
    if (!catalog.get().songs.some(s=>s.id===id) || !validSources(req.body) ||
        ![start,rutubeStart].every(n=>Number.isFinite(n) && n>=0 && n<=86400)) return res.sendStatus(400)
    catalog.updateSources(id,{youtube,rutube,rutubeKey,start,rutubeStart})
    res.sendStatus(204)
  })
  api.use((req,res)=>res.sendStatus(404))
  api.use((error: {status?: number},_req: Request,res: Response,_next: NextFunction)=>
    res.status(error.status || 500).json({error:'badRequest'}))
  return app
}
