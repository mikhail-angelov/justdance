import express from 'express'
import compression from 'compression'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createApi } from './api.ts'
import { Catalog } from './catalog.ts'
import { Database } from './database.ts'
import { startDigest } from './digest.ts'
import { R2 } from './r2.ts'
import { serveSite } from './site.ts'
import { cacheStatic } from './video.ts'

export function createApp(env:NodeJS.ProcessEnv, assets='dist', dev=false) {
  const root = env.MOVE_DATA || join(homedir(),'.local/share/move-party')
  const library = join(root,'library')
  const videos = join(root,'videos')
  mkdirSync(library,{recursive:true,mode:0o700})
  mkdirSync(videos,{recursive:true,mode:0o700})
  const production = env.NODE_ENV==='production'
  let password = env.ADMIN_PASSWORD
  if (password===undefined && !production) {
    const file = join(root,'admin-password')
    if (!existsSync(file)) writeFileSync(file,randomBytes(32).toString('base64url')+'\n',{mode:0o600,flag:'wx'})
    password = readFileSync(file,'utf8').trim()
  }
  if (!password || password.length<16) throw Error('Admin password must contain at least 16 characters')
  const db = new Database(root)
  const r2 = new R2(env)
  const paths = {library,videos,local:production ? undefined : 'local'}
  const catalog = new Catalog(db,paths,!!r2.origin)
  const domains = [env.SITE_DOMAIN,env.EN_DOMAIN].flatMap(d=>d ? [d.toLowerCase()] : [])
  const app = createApi({db,catalog,r2,paths,password,production,domains})
  if (!dev) {
    app.use(compression({
      filter: (req,res) => !req.headers.range && compression.filter(req,res),
    }))
    serveSite(app,env,assets)
    app.use('/assets',express.static(join(assets,'assets'),{maxAge:'1y',immutable:true}))
    app.use(express.static(assets,{setHeaders:cacheStatic}))
    if (paths.local) app.use('/local',express.static(paths.local,{index:false}))
  }
  const stopDigest = production && !dev ? startDigest(db,env) : undefined
  return {app,close:()=>{ stopDigest?.(); db.close() }}
}
