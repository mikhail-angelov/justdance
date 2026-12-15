import type { Pose } from '../types'
import { bones } from './scoring'

const colors = ['#d3ff40', '#ff83cc']
const links = [...bones, [6,7]]
type Body = Pose | null | undefined

function skeleton(ctx: CanvasRenderingContext2D, pose: Pose, color: string, thickness: number) {
  ctx.lineCap = 'round'
  ctx.beginPath()
  for (const [a,b] of links) {
    if (Math.min(pose[a][2], pose[b][2]) < .4) continue
    ctx.moveTo(pose[a][0], pose[a][1])
    ctx.lineTo(pose[b][0], pose[b][1])
  }
  ctx.strokeStyle = '#100e11aa'
  ctx.lineWidth = thickness * 1.65
  ctx.stroke()
  ctx.strokeStyle = color
  ctx.lineWidth = thickness
  ctx.stroke()
  ctx.fillStyle = '#fff8e9'
  ctx.lineWidth = thickness * .45
  for (const [x,y,visibility] of pose) {
    if (visibility < .4) continue
    ctx.beginPath()
    ctx.arc(x, y, thickness, 0, 2 * Math.PI)
    ctx.fill()
    ctx.stroke()
  }
}

export function drawCamera(canvas: HTMLCanvasElement, bodies: Body[], frame?: ImageBitmap) {
  const ctx = canvas.getContext('2d')!
  const { width, height } = canvas
  ctx.clearRect(0, 0, width, height)
  if (frame) {
    ctx.save()
    ctx.translate(width, 0)
    ctx.scale(-1, 1)
    ctx.drawImage(frame, 0, 0)
    ctx.restore()
  }
  if (bodies.length === 2) {
    ctx.fillStyle = '#ffffffab'
    ctx.fillRect(width/2 - 1, 0, 2, height)
  }
  bodies.forEach((pose,i) => {
    if (pose) skeleton(ctx, pose, colors[i], width / (frame ? 115 : 180))
  })
}

export function drawSkeletons(canvas: HTMLCanvasElement, poses: Body[], cameraHeight?: number) {
  const ctx = canvas.getContext('2d')!
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  const visible = poses.flatMap(pose=>pose ?? []).filter(p => p[2] >= .4)
  if (!visible.length) return
  const xs = visible.map(p => p[0])
  const left = Math.min(...xs), right = Math.max(...xs)
  const height = cameraHeight ?? 360
  const scale = Math.min(canvas.width / (right - left + height / 15), canvas.height / height)
  ctx.save()
  ctx.translate(canvas.width / 2, canvas.height / 2)
  ctx.scale(scale, scale)
  ctx.translate(-(left + right) / 2, -height / 2)
  poses.forEach((pose,i)=>{
    if (pose) skeleton(ctx, pose, cameraHeight ? colors[i] : '#65dcff', Math.max(height / 120, 5 / scale))
  })
  ctx.restore()
}
