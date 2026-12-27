import '@fontsource/anton/latin-400.css'
import '@fontsource-variable/golos-text'
import { createElement, Maximize, Minimize, Moon } from 'lucide'
import './camera.css'
import { drawCamera } from '../client/poses'
import type { Pose } from '../types'

const key = location.hash.slice(1)
history.replaceState(null,'',location.pathname)
const video = document.querySelector('video')!
const canvas = document.querySelector('canvas')!
const status = document.querySelector('strong')!
const connect = document.querySelector<HTMLButtonElement>('#connect')!
const fullscreen = document.querySelector<HTMLButtonElement>('#fullscreen')!
const light = document.querySelector<HTMLButtonElement>('#light')!
const format = document.querySelector<HTMLElement>('#format')!
const stop = document.querySelector<HTMLButtonElement>('#stop')!
const main = document.querySelector('main')!
let socket: WebSocket | undefined
let worker: Worker | undefined
let wake: WakeLockSentinel | undefined
let run = 0
let players = 0
let modelPlayers = 0
let busy = false
let animation = 0
let lastFrame = 0
let connectionTimer = 0
let boost: OffscreenCanvasRenderingContext2D | undefined
let exposure = ''
const brightness = 'brightness(1.8)'

function updateFormat() {
  const {videoWidth:w,videoHeight:h} = video
  if (!w || !h || !socket) return
  format.textContent = exposure || (w>h ? w+' × '+h : UI.phoneTurn)
}
video.onresize = updateFormat
light.append(createElement(Moon,{'aria-hidden':'true'}))

function setupLight(track:MediaStreamTrack) {
  const capabilities = track.getCapabilities?.() as MediaTrackCapabilities & {
    exposureCompensation?: {max:number,step:number}
  }
  const range = capabilities?.exposureCompensation
  const current = ()=>(track.getSettings() as MediaTrackSettings & {exposureCompensation?:number}).exposureCompensation
  const initial = current() ?? 0
  light.hidden = false
  light.onclick = async ()=>{
    const enable = light.ariaPressed!=='true'
    light.disabled = true
    try {
      if (range && range.max>initial && !boost) {
        const step = range.step || 1
        const value = enable ? Math.min(range.max,initial+Math.max(1,Math.round(1/step))*step) : initial
        const setting = {exposureCompensation:value} as MediaTrackConstraintSet
        await track.applyConstraints({advanced:[setting]}).catch(()=>{})
        if (track.readyState==='ended') return
      }
      const gain = (current() ?? initial)-initial
      if (enable && gain<=0) {
        // Brighten the actual detector input, not just the viewfinder.
        boost = new OffscreenCanvas(video.videoWidth,video.videoHeight).getContext('2d') ?? undefined
        if (!boost || !('filter' in boost)) throw Error()
        boost.filter = brightness
        video.style.filter = boost.filter
      } else {
        boost = undefined
        video.style.filter = ''
      }
      exposure = gain>0 ? UI.phoneExposure+gain.toFixed(1)+' EV' : boost ? UI.phoneBoost : ''
      light.ariaPressed = String(!!exposure)
      updateFormat()
    } catch {
      boost = undefined
      format.textContent = UI.phoneNoLight
    } finally { light.disabled = false }
  }
}

function cameraFrame() {
  if (!boost) return createImageBitmap(video)
  const {videoWidth:w,videoHeight:h} = video
  const buffer = boost.canvas
  if (buffer.width!==w || buffer.height!==h) {
    buffer.width = w
    buffer.height = h
    boost.filter = brightness
  }
  boost.drawImage(video,0,0)
  return buffer.transferToImageBitmap()
}

function updateFullscreen() {
  const expanded = !!document.fullscreenElement
  fullscreen.ariaLabel = expanded ? UI.exitFull : UI.full
  fullscreen.replaceChildren(createElement(expanded ? Minimize : Maximize,{'aria-hidden':'true'}))
}
document.onfullscreenchange = updateFullscreen
fullscreen.onclick = async ()=>{
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await document.documentElement.requestFullscreen()
  } catch {
    format.textContent = UI.phoneNoFull
  }
}

function finish(message:string) {
  clearTimeout(connectionTimer)
  cancelAnimationFrame(animation)
  socket?.close()
  socket = undefined
  worker?.terminate()
  worker = undefined
  const stream = video.srcObject as MediaStream | null
  stream?.getTracks().forEach(track=>track.stop())
  video.srcObject = null
  boost = undefined
  light.hidden = true
  void wake?.release()
  main.classList.remove('live')
  canvas.hidden = stop.hidden = connect.hidden = fullscreen.hidden = format.hidden = true
  if (document.fullscreenElement) void document.exitFullscreen()
  status.textContent = message+UI.phoneRetry
}

function next() {
  if (!worker || busy) return
  if (!players) {
    canvas.hidden = true
    status.textContent = UI.phoneChoose
    return
  }
  if (modelPlayers!==players) {
    busy = true
    worker.postMessage({count:players})
    return
  }
  animation = requestAnimationFrame(capture)
}

async function capture(time:number) {
  if (!players || !worker || busy) return
  if (time-lastFrame<50 || video.readyState<2) return next()
  lastFrame = time
  busy = true
  const id = run
  try {
    const frame = await cameraFrame()
    if (!worker || id!==run) {
      frame.close()
      busy = false
      return next()
    }
    if (canvas.width!==frame.width) canvas.width = frame.width
    if (canvas.height!==frame.height) canvas.height = frame.height
    worker.postMessage({id,frame,timestamp:time,time},[frame])
  } catch { finish(UI.phoneFrameError) }
}

async function start(ws:WebSocket) {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio:false, video:{facingMode:'user',width:{ideal:960},height:{ideal:540}},
    })
    if (socket!==ws) return stream.getTracks().forEach(track=>track.stop())
    video.srcObject = stream
    stream.getVideoTracks()[0].onended = ()=>finish(UI.cameraLost)
    await video.play()
    if (socket!==ws) return
    main.classList.add('live')
    setupLight(stream.getVideoTracks()[0])
    updateFullscreen()
    format.hidden = false
    fullscreen.hidden = !document.fullscreenEnabled
    updateFormat()
    navigator.wakeLock?.request('screen').then(lock=>{
      if (socket===ws) wake = lock
      else void lock.release()
    }).catch(()=>{})
    status.textContent = UI.phoneModel
    worker = new Worker(new URL('../client/pose.worker.ts',import.meta.url),{type:'module'})
    worker.onerror = ()=>finish(UI.noTracking)
    worker.onmessage = ({data})=>{
      if (socket!==ws) return
      if (data.error) return finish(UI.modelError)
      if (data.progress!==undefined) {
        status.textContent = UI.phoneProgress+data.progress+'%'
        return
      }
      busy = false
      if (data.ready) {
        if (!modelPlayers) ws.send('{"type":"ready"}')
        modelPlayers = data.ready
      } else if (data.id===run && players) {
        const poses:Pose[] = data.poses
        canvas.hidden = false
        drawCamera(canvas,poses)
        status.textContent = UI.phoneFrame+poses.length+' / '+players
        if (ws.bufferedAmount<8192) ws.send(JSON.stringify({
          type:'pose',id:run,time:data.time,width:canvas.width,height:canvas.height,poses,
        }))
      }
      next()
    }
    busy = true
    worker.postMessage({count:1,assetOrigin:''})
  } catch { finish(UI.phoneDenied) }
}

if (!/^[\w-]{32}$/.test(key)) finish(UI.phoneInvalid)
connect.onclick = ()=>{
  connect.hidden = true
  stop.hidden = false
  status.textContent = UI.phonePairing
  const ws = socket = new WebSocket('/phone-link')
  ws.onopen = ()=>ws.send(JSON.stringify({type:'join',key}))
  ws.onclose = e=>{
    if (socket===ws) finish(e.code===1008 ? UI.phoneUsed : UI.phoneClosed)
  }
  ws.onmessage = event=>{
    if (socket!==ws) return
    const msg = JSON.parse(event.data)
    if (msg.type==='joined' || msg.type==='sync') {
      clearTimeout(connectionTimer)
      connectionTimer = window.setTimeout(()=>finish(UI.phoneGameLost),30000)
    }
    if (msg.type==='joined') void start(ws)
    if (msg.type==='sync') {
      ws.send(JSON.stringify({type:'clock',at:msg.at,now:performance.now()}))
    }
    if (msg.type==='run') {
      cancelAnimationFrame(animation)
      players = msg.count
      run = msg.id
      next()
    }
  }
}
stop.onclick = ()=>finish(UI.phoneCameraOff)
window.addEventListener('pagehide',()=>finish(UI.phonePageClosed))
document.addEventListener('visibilitychange',()=>{
  if (document.hidden && socket) finish(UI.phoneHidden)
})
