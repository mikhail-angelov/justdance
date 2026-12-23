import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'

const { chromium } = createRequire(import.meta.url)(join(homedir(),'.local/share/playwright/node_modules/playwright'))
const image = process.argv[2]
assert(image, 'Запусти make e2e')
const settings = existsSync('.env') ? parseEnv(readFileSync('.env','utf8')) : {}
const site = 'http://localhost:3000'
const cdn = (process.env.R2_PUBLIC_URL || settings.R2_PUBLIC_URL)?.replace(/\/+$/,'')
const domain = process.env.SITE_DOMAIN || settings.SITE_DOMAIN
assert(/^https:\/\/[a-z0-9.-]+$/i.test(cdn || '') && /^[a-z0-9.-]+$/i.test(domain || ''),'Задай SITE_DOMAIN и R2_PUBLIC_URL в .env')
const docker = (...args) => execFileSync('docker',args,{encoding:'utf8'}).trim()

async function catalog(origin) {
  const response = await fetch(origin+'/api/catalog',{signal:AbortSignal.timeout(15000)})
  assert.equal(response.status,200,origin+'/api/catalog')
  const {songs} = await response.json()
  assert(songs.length, 'Пустой каталог '+origin)
  return songs
}

// Seed only public metadata. No production SQLite, sessions, tokens or local video files.
async function seed(container,songs,preview) {
  for (let i=0; i<40; i++) {
    if (await fetch(site+'/api/health',{signal:AbortSignal.timeout(1000)}).then(r=>r.ok,()=>false)) break
    if (i===39) throw Error('Контейнер не ответил на /api/health')
    await sleep(250)
  }
  // Production keeps a small backup preview alongside the manifest, never the full MP4.
  execFileSync('docker',['exec','-i',container,'sh','-c',
    'mkdir -p /data/videos/previews && cat > /data/videos/previews/good-feeling.mp4'],{input:preview})
  execFileSync('docker',['exec','-i',container,'node','--input-type=module','-e',`
    import {existsSync,readFileSync,writeFileSync} from 'node:fs'
    const songs = JSON.parse(readFileSync(0,'utf8'))
    if (existsSync('src/server/database.ts')) {
      const {Database} = await import('./src/server/database.ts')
      const builtins = new Set(JSON.parse(readFileSync('songs.json','utf8')).map(s=>s.id))
      const db = new Database('/data')
      try {
        for (const song of songs) {
          if (!builtins.has(song.id) && song.trackUrl?.startsWith('/track-assets/')) db.saveTrack(song,[])
        }
      } finally { db.close() }
    }
    writeFileSync('/data/videos/r2.json',JSON.stringify(Object.fromEntries(songs.map(s=>[s.id,s.r2]))))
  `],{input:JSON.stringify(songs)})
}

async function play(browser,reference) {
  const songs = await catalog(site)
  const missing = reference.filter(s=>!songs.some(x=>x.id===s.id && x.r2?.video===s.r2?.video))
  console.log('Каталог · '+songs.length+' локально, '+reference.length+' в продакшне')
  const song = songs.find(s=>s.id==='good-feeling')
  assert(song?.r2?.video.startsWith(cdn+'/videos/'),'Нет Good Feeling в R2')
  const page = await browser.newPage({permissions:['camera']})
  page.setDefaultTimeout(30000)
  const errors = []
  const assets = new Set()
  page.on('request',request=>{
    if (request.url()===site+'/api/media') {
      const {kind,status,offset} = request.postDataJSON()
      if (['error','timeout','retry','exhausted','s3'].includes(kind)) console.warn('Видео ·',kind,status,offset)
    }
  })
  page.context().on('requestfailed',request=>{
    const url = new URL(request.url())
    if (url.origin===cdn && request.failure()?.errorText!=='net::ERR_ABORTED')
      console.warn('CDN ·',url.pathname,request.failure()?.errorText)
  })
  page.on('pageerror',error=>errors.push(error.name+': '+error.message.split('?')[0]))
  page.context().on('response',response=>{
    const url = new URL(response.url())
    if (response.ok() && (url.origin===cdn || url.hostname.endsWith('.r2.cloudflarestorage.com')))
      assets.add(url.pathname.split('/').pop())
  })
  await page.goto(site,{waitUntil:'domcontentloaded'})
  await page.waitForFunction(()=>navigator.serviceWorker.controller)
  await page.locator('#solo').click()
  const tile = page.locator('#songs .tile').filter({has:page.getByText(song.title,{exact:true})})
  await tile.locator('.card').click()
  await page.locator('#countdown').waitFor()
  console.log('Камера и обратный отсчёт запущены')
  const sample = await page.waitForFunction(urls=>Array.from(document.querySelectorAll('#songs video'))
    .find(v=>urls.includes(v.currentSrc) && !v.paused && !v.muted && v.currentTime>0)?.currentSrc,
    [song.r2.preview,site+song.preview],{timeout:8000}).catch(()=>false)
  if (sample) console.log('Музыка при отсчёте ·',await sample.jsonValue()===song.r2.preview ? 'CDN' : 'резервное превью')
  if (!sample) {
    const status = await tile.locator('video').evaluate(v=>({
      source:v.currentSrc && new URL(v.currentSrc).origin, paused:v.paused, muted:v.muted,
      time:v.currentTime, ready:v.readyState, error:v.error?.code
    }))
    console.warn('Превью ·',status)
    errors.push('Не заиграло превью при отсчёте')
  }
  await page.waitForFunction(url=>{
    const video = document.querySelector('#clip')
    return video.currentSrc===url && !video.paused && video.currentTime>2 && video.videoWidth>0
  },song.r2.video).catch(async error=>{
    console.error(await page.evaluate(()=>{
      const v = document.querySelector('#clip')
      return {time:v.currentTime,ready:v.readyState,code:v.error?.code,
        warning:document.querySelector('#track-warning').textContent,source:new URL(v.currentSrc || location.href).origin}
    }))
    throw error
  })
  await page.locator('#meters .stars').waitFor()
  console.log('Good Feeling · Chrome воспроизводит MP4 из R2, счётчик активен')
  await page.waitForFunction(()=>parseFloat(document.querySelector('#meters .stars')?.style.getPropertyValue('--earned'))>0)
  await page.locator('#pause').click()
  await page.locator('#resume').click()
  const clip = page.locator('#clip')
  const position = await clip.evaluate(v=>v.currentTime)
  await page.waitForFunction(t=>document.querySelector('#clip').currentTime>t+1,position)
  // Exercise an actual Range seek and ended event without waiting for the whole song.
  await clip.evaluate(v=>{v.currentTime=v.duration-2})
  await page.locator('#modal[open] .stars').waitFor()
  console.log('Начислены баллы, пауза и продолжение работают, показан результат')
  if (missing.length) errors.push('Расхождения каталога: '+missing.map(s=>s.id).join(', '))
  const motion = song.trackUrl?.split('/').pop()
  if (!assets.has(motion)) errors.push('Разметка Good Feeling не получена из R2')
  if (errors.length) throw Error(errors.join('\n'))
}

const endpoint = !process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST || docker('context','inspect','--format','{{.Endpoints.docker.Host}}')
assert(endpoint.startsWith('unix://'),'Для E2E нужен локальный Docker')
const keys = ['R2_ACCOUNT_ID','R2_BUCKET','R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY']
const env = {...process.env}
for (const key of keys) env[key] ||= settings[key]
const reference = await catalog('https://'+domain)
const preview = reference.find(s=>s.id==='good-feeling')?.r2?.preview
assert(preview?.startsWith(cdn+'/videos/previews/'),'Нет превью Good Feeling')
const work = mkdtempSync(join(tmpdir(),'move-e2e-'))
const camera = join(work,'camera.y4m')
let container, browser
try {
  const response = await fetch(preview,{signal:AbortSignal.timeout(15000)})
  assert(response.ok,'Не удалось получить превью для виртуальной камеры')
  const bytes = Buffer.from(await response.arrayBuffer())
  execFileSync('ffmpeg',['-v','error','-i','pipe:0','-an','-vf','fps=12,hflip,scale=640:360','-pix_fmt','yuv420p',camera],
    {input:bytes})
  container = execFileSync('docker',['run','--rm','-d','-p','127.0.0.1:3000:3000','--tmpfs','/data:uid=1000,gid=1000',
    // The local browser talks directly to the container over HTTP.
    '-e','NODE_ENV=test','-e','ADMIN_PASSWORD='+randomUUID(),'-e','R2_PUBLIC_URL='+cdn,
    ...keys.flatMap(key=>['-e',key]),image],{env,encoding:'utf8'}).trim()
  await seed(container,reference,bytes)
  browser = await chromium.launch({channel:'chrome',args:[
    '--use-fake-device-for-media-stream','--use-file-for-fake-video-capture='+camera,
    '--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE '+new URL(cdn).hostname+', EXCLUDE *.r2.cloudflarestorage.com'
  ]})
  await play(browser,reference)
} finally {
  await browser?.close()
  if (container) docker('stop','-t','2',container)
  rmSync(work,{recursive:true})
}
