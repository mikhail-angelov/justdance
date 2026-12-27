import { execFile, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { homedir, networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import { phoneRelay } from '../server/phone.ts'
import type { Song } from '../types.ts'
import { createApp } from '../server/app.ts'
import { Database } from '../server/database.ts'
import { siteTemplate } from '../server/site.ts'

// The TV uses adb reverse. The phone uses either USB loopback or HTTPS over Wi-Fi.
const origin = 'http://localhost:3000'
const usb = process.argv.includes('--usb')
const ip = usb ? '127.0.0.1' : networkInterfaces().en0?.find(i=>i.family==='IPv4' && !i.internal)?.address
if (!ip || (!usb && !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip))) {
  throw Error('Подключи Mac к локальной сети Wi-Fi на en0.')
}
const phoneOrigin = usb ? 'http://localhost:3443' : 'https://'+ip+':3443'
const assets = 'local/phone/dist'
const root = join(homedir(),'.local/share/move-party-phone')
mkdirSync(root,{recursive:true,mode:0o700})
const env = {...process.env,NODE_ENV:'development',MOVE_DATA:root}
const catalog = await fetch('https://'+(process.env.SITE_DOMAIN || 'justdance.bconf.com')+'/api/catalog',{
  signal:AbortSignal.timeout(15000),
})
if (!catalog.ok) throw Error('Каталог недоступен: HTTP '+catalog.status)
const {songs} = await catalog.json() as {songs:Song[]}
const db = new Database(root)
try {
  for (const song of songs) db.saveTrack(song,[])
} finally { db.close() }

const {app,close} = createApp(env,assets,true)
const home = siteTemplate(env)(readFileSync(assets+'/index.html','utf8'))
app.get('/',(_req,res)=>res.set('Cache-Control','no-store').send(home))
app.use(express.static(assets))
const server = createServer((req,res)=>{
  if (req.headers.host!=='localhost:3000') return res.writeHead(403).end()
  app(req,res)
})
server.on('close',close)

function localCertificate(address:string) {
  const dir = mkdtempSync(join(tmpdir(),'move-phone-'))
  const key = join(dir,'key.pem')
  try {
    const cert = execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes',
      '-keyout',key,'-days','1','-subj','/CN='+address,
      '-addext','subjectAltName=IP:'+address,'-addext','basicConstraints=critical,CA:FALSE'],
      {stdio:['ignore','pipe','pipe']})
    return {key:readFileSync(key),cert}
  } finally { rmSync(dir,{recursive:true}) }
}

// Keep the game API and the local database off the LAN.
const phone = express()
const phoneHost = new URL(phoneOrigin).host
phone.use((req,res,next)=>{
  if (req.headers.host!==phoneHost) return res.sendStatus(403)
  next()
})
phone.use('/assets',express.static(assets+'/assets'))
phone.get(['/phone.html','/pose.task'],express.static(assets))
const cameraServer = usb ? createServer(phone) : createHttpsServer(localCertificate(ip),phone)

// Only open the local page on the USB device that has our port forwarded.
function openOnPhone(url:string) {
  execFile('adb',['-d','reverse','--list'],{timeout:3000},(error,ports)=>{
    if (error || !/ tcp:3443 tcp:3443\s*$/m.test(ports)) {
      console.warn('Проверь USB и проброс порта 3443 на телефоне.')
      return
    }
    execFile('adb',['-d','shell','am','start','-a','android.intent.action.VIEW','-d',url],
      {timeout:5000},error=>{
        if (error) console.warn('Не удалось открыть браузер на телефоне.')
      })
  })
}

const attach = phoneRelay()
attach(server,client=>client===origin ? {phoneOrigin,role:'host',onCode:usb ? openOnPhone : undefined} : undefined)
attach(cameraServer,client=>client===phoneOrigin ? {phoneOrigin,role:'join'} : undefined)
cameraServer.listen(3443,ip,()=>console.log('MOVE! · Телефон · '+phoneOrigin))
server.listen(3000,'127.0.0.1',()=>console.log('MOVE! · Камера телефона · '+origin))
