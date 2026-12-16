import type { Pose } from '../types'
import { upperBodyVisible } from './scoring'

export const framingText = {
  good: '✓ В кадре',
  missing: 'Встань в кадр',
  arms: 'Руки в кадр',
  shoulders: 'Плечи в кадр',
  closer: 'Шаг ближе',
  farther: 'Шаг назад',
  left: '← Шаг влево',
  right: 'Шаг вправо →',
  up: '↑ Камеру выше',
  down: '↓ Камеру ниже',
}
export type Framing = keyof typeof framingText

// The worker already mirrors the image. Each player owns one side of the screen.
function assess(pose: Pose | undefined, lane: number, width: number, height: number): Framing {
  if (!pose) return 'missing'
  const [a,b] = pose
  const x = (a[0]+b[0])/2/width - lane
  const y = (a[1]+b[1])/2/height
  if (Math.min(a[2],b[2]) < .4) {
    const visible = a[2] >= .4 ? a : b[2] >= .4 ? b : null
    if (visible && visible[0]/width-lane < .18) return 'right'
    if (visible && visible[0]/width-lane > .82) return 'left'
    return 'shoulders'
  }
  const span = Math.hypot(a[0]-b[0],a[1]-b[1])
  if (span > .55*Math.min(width,height)) return 'farther'
  const margin = Math.max(.22,span*.7/width)
  if (x < margin) return 'right'
  if (x > 1-margin) return 'left'
  if (y < .14) return 'up'
  if (y > .64) return 'down'
  // A sideways turn also narrows the shoulders. Check arm length before suggesting a step.
  const smallArms = [0,1].every(i => {
    const [ex,ey,confidence] = pose[i+2]
    return confidence >= .4 && Math.hypot(ex-pose[i][0],ey-pose[i][1]) < .11*height
  })
  if (span < .11*height && smallArms) return 'closer'
  if (Math.min(a[2],b[2]) < .6) return 'shoulders'
  if (Math.min(pose[2][2],pose[3][2]) < .4) return 'arms'
  return 'good'
}

// Hold a correction longer during a dance so a brief turn or raised arm doesn't flash a warning.
export class FramingGuide {
  private pending: {hint: Framing, since: number}[] = []

  update(bodies: (Pose|undefined)[], width: number, height: number, current: readonly Framing[], dancing: boolean) {
    const now = performance.now()
    const hints = bodies.map((pose,i)=>assess(pose,i,width/bodies.length,height))
    const next = hints.map((hint,i) => {
      if ((hint === 'up' || hint === 'down') && !hints.every(other => other === hint)) {
        const pose = bodies[i]!
        hint = upperBodyVisible(pose) ? 'good' : 'arms'
      }
      if (this.pending[i]?.hint !== hint) this.pending[i] = {hint,since:now}
      const delay = dancing ? (hint === 'good' ? 600 : 1400) : (hint === 'good' ? 350 : 800)
      return !current[i] || now-this.pending[i].since >= delay ? hint : current[i]
    })
    if (next.some((hint,i)=>hint !== current[i])) return next
  }
}
