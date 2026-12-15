import type { Track, Pose } from '../types'

function center(p: Pose) { return p[0][0] + p[1][0] }

// Mean angular travel over one third of a second. Ignore low-confidence joints
// and match dancers by position so that swapping detector order isn't a move.
export function intensity(track: Track) {
  const jump = Math.max(1, Math.round(track.fps / 3))
  const people = (i: number) => track.frames[i] ? [track.frames[i]!, ...(track.extras?.[i] ?? [])] : []
  let sum = 0, count = 0
  for (let i = jump; i < track.frames.length; i += jump) {
    for (const pose of people(i)) {
      const earlier = people(i-jump).sort((a,b) => Math.abs(center(a)-center(pose)) - Math.abs(center(b)-center(pose)))[0]
      if (!earlier || Math.abs(center(earlier)-center(pose)) > 160) continue
      for (let j = 0; j < 4; j++) {
        if (Math.min(pose[j][2],pose[j+2][2],earlier[j][2],earlier[j+2][2]) < .55) continue
        const angle = (p: Pose) => Math.atan2(p[j+2][1]-p[j][1],p[j+2][0]-p[j][0])
        sum += Math.acos(Math.cos(angle(pose)-angle(earlier)))
        count++
      }
    }
  }
  return count ? sum / count : 0
}

export function difficulty(track: Track) {
  const value = intensity(track)
  return value < .745 ? 1 : value < .83 ? 2 : 3
}
