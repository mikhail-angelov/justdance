import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'vite'

const hash = 'a'.repeat(32)
const url = 'https://cdn.example.com/videos/test.mp4?v=100-'+hash
const song = {id:'test',personal:true,start:0,r2:{video:url}}

// Exercise the real player without a network or a decoder. The CDN never sends metadata.
const video = Object.assign(new EventTarget(),{
  currentTime:0, readyState:0, buffered:{length:0}, load(){}, pause(){}, removeAttribute(){},
})
Object.defineProperty(video,'currentSrc',{get:()=>video.src})
const worker = Object.assign(new EventTarget(),{controller:{}})
navigator.serviceWorker = worker
globalThis.location = new URL('http://localhost/')
globalThis.UI = {server:'Server'}
globalThis.window = Object.assign(new EventTarget(),{setTimeout:(...args)=>setTimeout(...args)})
globalThis.document = {
  querySelector:selector=>selector==='#clip' ? video : {querySelector:()=>({}),querySelectorAll:()=>[],replaceChildren(){}},
  getElementById:()=>({style:{}}),
}
globalThis.requestAnimationFrame = globalThis.cancelAnimationFrame = ()=>{}

let player
test.before(async t=>{
  const vite = await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},
    optimizeDeps:{noDiscovery:true}})
  t.after(()=>vite.close())
  const {playback} = await vite.ssrLoadModule('/src/client/playback.ts')
  player = playback(assert.fail,assert.fail,()=>true)
})

async function start(t,controller) {
  t.mock.timers.enable({apis:['setTimeout']})
  worker.controller = controller
  player.preload(song)
  await player.open(song,assert.fail)
  assert.equal(video.src,url)
}
test.afterEach(()=>player.close())

test('MP4 falls back to signed R2 when the controlling worker stays silent',async t=>{
  await start(t,{})
  t.mock.timers.tick(7000)
  assert.equal(video.src,'/api/r2/'+hash)
})

test('the player lets the worker finish its own R2 retry',async t=>{
  await start(t,{})
  t.mock.timers.tick(5500)
  worker.dispatchEvent(new MessageEvent('message',{data:{type:'video-cache',url,kind:'resume'}}))
  t.mock.timers.tick(10000)
  assert.equal(video.src,url)
  t.mock.timers.tick(5000)
  assert.equal(video.src,'/api/r2/'+hash)
})

test('without a controller the player goes directly to R2 after five seconds',async t=>{
  await start(t,null)
  t.mock.timers.tick(5000)
  assert.equal(video.src,'/api/r2/'+hash)
})
