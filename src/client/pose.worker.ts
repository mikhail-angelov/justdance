import { PoseLandmarker } from '@mediapipe/tasks-vision'
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url'
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url'

let model: PoseLandmarker
let players = 0

// Vite fingerprints the WASM filename only in production.
const wasmUrl = import.meta.env.DEV ? wasmBinaryPath + '?v=' + import.meta.env.VITE_WASM_VERSION : wasmBinaryPath
const assets = [wasmUrl, '/pose.task?v=' + import.meta.env.VITE_POSE_VERSION]
  .map(path => new URL(path, self.location.href).href)

async function loadModel(count: number) {
  // Storage may be disabled or full. Recognition still works without it.
  let cache: Cache | undefined
  try { cache = await self.caches.open('move-pose') } catch {}
  const cached = await Promise.all(assets.map(url => cache?.match(url).catch(() => undefined)))
  const responses = await Promise.all(assets.map((url,i) => cached[i] ?? fetch(url)))
  const sizes = responses.map(r => Number(r.headers.get('content-length')))
  const total = sizes[0] + sizes[1]
  let received = 0, progress = 0
  const files = await Promise.all(responses.map(async response => {
    if (!response.ok || !response.body) throw Error(response.url + ' HTTP ' + response.status)
    const reader = response.body.getReader()
    const chunks: Uint8Array<ArrayBuffer>[] = []
    while (true) {
      const {done,value} = await reader.read()
      if (done) break
      chunks.push(value)
      received += value.byteLength
      if (sizes.every(Boolean)) {
        const next = Math.min(94,Math.floor(received / total * 95))
        if (next !== progress) {
          progress = next
          self.postMessage({progress})
        }
      }
    }
    return new Blob(chunks,{type:response.headers.get('content-type') || ''})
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
    if (cache) await Promise.allSettled(assets.map(url => cache.delete(url)))
    throw error
  } finally {
    URL.revokeObjectURL(binary)
  }
  if (cache && cached.some(response => !response)) {
    try {
      for (const [i,url] of assets.entries()) {
        if (!cached[i]) await cache.put(url,new Response(files[i],{
          headers:{'Content-Length':String(files[i].size)},
        }))
      }
      for (const key of await cache.keys()) {
        if (!assets.includes(key.url)) await cache.delete(key)
      }
    } catch (error) { console.warn('Не удалось сохранить модель в кэше',error) }
  }
  return detector
}
// Reverse the anatomical pairs as well as x so players can mirror the coach.
const joints = [12, 11, 14, 13, 16, 15, 24, 23, 26, 25, 28, 27]

self.onmessage = async ({ data }) => {
  const frame: ImageBitmap | undefined = data.frame
  try {
    if (!frame) {
      if (!model) model = await loadModel(data.count)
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
