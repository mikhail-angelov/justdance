import { PoseLandmarker } from '@mediapipe/tasks-vision'
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url'
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url'

let model: PoseLandmarker
// Reverse the anatomical pairs as well as x so players can mirror the coach.
const joints = [12, 11, 14, 13, 16, 15, 24, 23, 26, 25, 28, 27]

self.onmessage = async ({ data }) => {
  const frame: ImageBitmap | undefined = data.frame
  try {
    if (!frame) {
      const files = { wasmLoaderPath, wasmBinaryPath }
      model = await PoseLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: '/pose.task' },
        runningMode: 'VIDEO',
        numPoses: data.count,
      })
      self.postMessage({ ready: true })
      return
    }
    const { landmarks } = model.detectForVideo(frame, data.timestamp)
    const poses = landmarks.map(body => joints.map(index => {
      const p = body[index]
      const inFrame = p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1
      return [(1 - p.x) * frame.width, p.y * frame.height, inFrame ? p.visibility : 0]
    }))
    if (data.debug) {
      self.postMessage({ poses, time: data.time, frame }, { transfer: [frame] })
    } else {
      self.postMessage({ poses, time: data.time })
    }
  } catch (error) {
    self.postMessage({ error: String(error) })
  } finally {
    frame?.close()
  }
}
