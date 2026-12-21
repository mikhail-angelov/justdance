import { PoseLandmarker } from '@mediapipe/tasks-vision'
import { cdnUrl } from './cdn'
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url'
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url'

let model: PoseLandmarker
let players = 0

const assets: {hash:string,size:number}[] = [import.meta.env.VITE_WASM, import.meta.env.VITE_POSE]
// Cache by the local URL so a change of CDN never invalidates the browser cache.
const wasmUrl = import.meta.env.DEV ? wasmBinaryPath + '?v=' + assets[0].hash.slice(0,16) : wasmBinaryPath
const urls = [wasmUrl, '/pose.task?v=' + assets[1].hash.slice(0,16)]
  .map(path => new URL(path, self.location.href).href)

async function download(url: string, index: number, report: (bytes:number)=>void, mirror = false) {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  function resetTimeout() {
    if (!mirror) return
    clearTimeout(timer)
    timer = setTimeout(()=>controller.abort(),5000)
  }
  resetTimeout()
  try {
    const response = await fetch(url,{signal:controller.signal})
    if (!response.ok || !response.body) throw Error(url + ' HTTP ' + response.status)
    const reader = response.body.getReader()
    const chunks: Uint8Array<ArrayBuffer>[] = []
    let received = 0
    while (true) {
      const {done,value} = await reader.read()
      if (done) break
      resetTimeout()
      received += value.byteLength
      if (received > assets[index].size) throw Error('Unexpected asset size')
      chunks.push(value)
      report(received)
    }
    const file = new Blob(chunks,{type:response.headers.get('content-type') || ''})
    if (mirror) {
      const digest = await crypto.subtle.digest('SHA-256',await file.arrayBuffer())
      const hash = Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')
      if (hash !== assets[index].hash) throw Error('Asset checksum mismatch')
    }
    return file
  } finally {
    clearTimeout(timer)
  }
}

async function loadModel(count: number, origin: string) {
  // Storage may be disabled or full. Recognition still works without it.
  let cache: Cache | undefined
  try { cache = await self.caches.open('move-pose') } catch {}
  const cached = await Promise.all(urls.map(url => cache?.match(url).catch(() => undefined)))
  const total = assets[0].size + assets[1].size
  const received = [0,0]
  let progress = 0
  const files = await Promise.all(urls.map(async (url,i) => {
    function report(bytes: number) {
      received[i] = bytes
      const next = Math.min(94,Math.floor((received[0]+received[1]) / total * 95))
      if (next > progress) {
        progress = next
        self.postMessage({progress})
      }
    }
    if (cached[i]) {
      report(assets[i].size)
      return cached[i].blob()
    }
    if (origin) {
      try { return await download(cdnUrl(origin+'/assets/'+assets[i].hash+'.bin'),i,report,true) }
      catch { report(0) }
    }
    return download(url,i,report)
  }))
  self.postMessage({progress:95})
  const [wasm, task] = files
  const binary = URL.createObjectURL(wasm)
  let detector: PoseLandmarker
  try {
    detector = await PoseLandmarker.createFromOptions({wasmLoaderPath, wasmBinaryPath:binary}, {
      baseOptions: { modelAssetBuffer: new Uint8Array(await task.arrayBuffer()) },
      runningMode:'VIDEO', numPoses:count,
    })
  } catch (error) {
    // A retry must not reuse a broken cached file.
    if (cache) await Promise.allSettled(urls.map(url => cache.delete(url)))
    throw error
  } finally {
    URL.revokeObjectURL(binary)
  }
  if (cache && cached.some(response => !response)) {
    try {
      for (const [i,url] of urls.entries()) {
        if (!cached[i]) await cache.put(url,new Response(files[i],{
          headers:{'Content-Length':String(files[i].size)},
        }))
      }
      for (const key of await cache.keys()) {
        if (!urls.includes(key.url)) await cache.delete(key)
      }
    } catch (error) { console.warn(UI.modelCache,error) }
  }
  return detector
}
// Reverse the anatomical pairs as well as x so players can mirror the coach.
const joints = [12, 11, 14, 13, 16, 15, 24, 23, 26, 25, 28, 27]

self.onmessage = async ({ data }) => {
  const frame: ImageBitmap | undefined = data.frame
  try {
    if (!frame) {
      if (!model) model = await loadModel(data.count,data.assetOrigin)
      else if (players !== data.count) await model.setOptions({numPoses:data.count})
      players = data.count
      self.postMessage({ready:players})
      return
    }
    const { landmarks } = model.detectForVideo(frame, data.timestamp)
    const poses = landmarks.map(body => joints.map(index => {
      const p = body[index]
      const inFrame = p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1
      return [(1 - p.x) * frame.width, p.y * frame.height, inFrame ? p.visibility : 0]
    }))
    if (data.debug) {
      self.postMessage({ poses, time: data.time, id:data.id, frame }, { transfer: [frame] })
    } else {
      self.postMessage({ poses, time: data.time, id:data.id })
    }
  } catch (error) {
    self.postMessage({error:String(error),id:data.id})
  } finally {
    frame?.close()
  }
}
