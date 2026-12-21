import type { Pose, Track } from '../types'
export function coachesAt(track: Track, index: number): Pose[] {
  const first = track.frames[index]
  if (!first) return []
  return [first, ...(track.extras?.[index] ?? [])]
}

// Detection order can change as the dancers move. Match the earlier torso by position.
function closestTorso(pose: Pose, candidates: Pose[]) {
  const x = (p: Pose) => p[6][0] + p[7][0]
  const distance = (p: Pose) => Math.abs(x(pose) - x(p))
  return candidates.reduce<Pose | undefined>((nearest, p) =>
    !nearest || distance(p) < distance(nearest) ? p : nearest, undefined)
}

// Shoulders, elbows, wrists, hips, knees, ankles, in left/right pairs.
const upperBody = [[0,2],[1,3],[2,4],[3,5],[0,1]]
export const bones = [...upperBody,[0,6],[1,7],[6,8],[7,9],[8,10],[9,11]]

function angle(pose: Pose, from: number, to: number) {
  return Math.atan2(pose[to][1] - pose[from][1], pose[to][0] - pose[from][0])
}

function distance(a: number, b: number) {
  return Math.acos(Math.max(-1, Math.min(1, Math.cos(a - b))))
}

function similarity(player: Pose, coach: Pose, previous?: Pose, earlier?: Pose | null) {
  let total = 0, weight = 0
  let expectedMotion = 0, actualMotion = 0
  for (const [from,to] of upperBody) {
    const confidence = Math.min(coach[from][2], coach[to][2])
    if (confidence < .4) continue
    if (Math.min(player[from][2], player[to][2]) < .4) continue
    const shoulders = to === 1
    const w = confidence * (shoulders ? .5 : 2)
    weight += w
    const a = angle(player, from, to), b = angle(coach, from, to)
    const tolerance = shoulders ? .48 : .82
    let error = distance(a,b) / tolerance
    if (previous && earlier && Math.min(earlier[from][2], earlier[to][2], previous[from][2], previous[to][2]) > .4) {
      const coachChange = b - angle(earlier, from, to)
      const playerChange = a - angle(previous, from, to)
      expectedMotion += w * distance(coachChange, 0)
      actualMotion += w * distance(playerChange, 0)
      error = Math.hypot(error, distance(coachChange, playerChange) / 1.15)
    }
    total += w * Math.exp(-(error ** 2))
  }
  if (weight < 3) return 0
  // Ignore small tracking jitter. A deliberate hold is valid when the coach holds too.
  const activity = expectedMotion / weight < .1 ? 1 :
    Math.min(1, Math.max(0, actualMotion - .035 * weight) / (.52 * expectedMotion))
  return activity * total / weight
}

// The same shoulder and arm measurements work at different camera distances.
function activity(pose: Pose, previous: Pose) {
  let travel = 0, visible = 0
  for (const [a,b] of upperBody) {
    if (Math.min(pose[a][2],pose[b][2],previous[a][2],previous[b][2]) < .4) continue
    travel += Math.min(1, Math.max(0, distance(angle(pose,a,b),angle(previous,a,b)) - .09))
    visible++
  }
  if (visible < 2) return 0
  const width = Math.max(30,Math.abs(pose[0][0]-pose[1][0]))
  const sway = Math.hypot(pose[0][0]+pose[1][0]-previous[0][0]-previous[1][0],
    pose[0][1]+pose[1][1]-previous[0][1]-previous[1][1]) / (2*width)
  return Math.min(1, travel / visible * 1.65 + Math.max(0,sway-.08)*.7)
}

// One award per half-second of the song, independent of camera frame rate.
export function upperBodyVisible(pose: Pose) {
  return pose[0][2] >= .4 && pose[1][2] >= .4 && Math.max(pose[2][2],pose[3][2]) >= .4
}

export class Score {
  points = 0
  combo = 0
  best = 0
  accuracy = 0
  feedback = ''
  visibleSeconds = 0
  private lastVisible: number | undefined
  private history: { time: number, pose: Pose }[] = []
  private sum = 0
  private energy = 0
  private moving = 0
  earned = 0
  private samples = 0
  private step = 0

  update(track: Track | null, time: number, pose?: Pose) {
    this.earned = 0
    const next = Math.floor(time * 2)
    if (next > this.step) {
      const energy = this.samples ? this.energy/this.samples : 0
      this.moving = energy > .1 ? Math.min(6,this.moving+1) : 0
      const freestyle = Math.min(1, .78*Math.sqrt(energy) + .22*this.moving/6)
      const match = this.samples ? this.sum/this.samples : 0
      this.accuracy = Math.round(100 * (track ? match : freestyle))
      this.earned = Math.round(100 * (track ? Math.max(match, .55*freestyle+.45*match) : freestyle))
      this.feedback = !this.samples ? '' : this.accuracy >= 85 ? UI.perfect :
        this.accuracy >= 66 ? UI.great : this.accuracy >= 45 ? UI.rhythm : UI.almost
      this.combo = this.accuracy >= 66 ? this.combo + 1 : 0
      this.best = Math.max(this.best, this.combo)
      this.points += this.earned
      this.step = next
      this.energy = this.sum = this.samples = 0
    }
    // Require both shoulders and at least one visible elbow. Ignore isolated detections.
    if (!pose || !upperBodyVisible(pose)) {
      this.lastVisible = undefined
      return
    }
    if (this.lastVisible !== undefined) this.visibleSeconds += Math.min(.25,Math.max(0,time-this.lastVisible))
    this.lastVisible = time
    while (this.history.length && this.history[0].time < time - .4) this.history.shift()
    const previous = this.history[0]
    this.history.push({ time, pose })
    if (previous) this.energy += activity(pose,previous.pose)
    this.samples++
    if (!track) return
    const index = Math.round(time * track.fps)
    const delta = previous ? index - Math.round(previous.time * track.fps) : 0
    let best = 0
    // Allow a short reaction delay and a small lead.
    for (let i = index - 4; i <= index + 1; i++) {
      const earlier = coachesAt(track, i - delta)
      for (const target of coachesAt(track, i)) {
        const prior = earlier.length > 1 ? closestTorso(target, earlier) : earlier[0]
        best = Math.max(best, similarity(pose, target, previous?.pose, prior))
      }
    }
    this.sum += best
  }
}
