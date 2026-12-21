import { Score } from './scoring'
import type { Pose, Track } from '../types'

export type Result = { name: string, points: number, best: number, rating: number }

// Only media time counts. Pausing the player never advances a round.
export class Round {
  readonly players: {name: string, score: Score}[]
  readonly start: number

  constructor(count: number, start: number) {
    this.start = start
    this.players = (count === 1 ? [UI.player] : [UI.left,UI.right]).map(name=>({name,score:new Score()}))
  }

  rating(points: number, duration: number) {
    const steps = Math.max(1,Math.round((duration-this.start)*2))
    return Math.min(5,points/(steps*15))
  }

  update(track: Track | null, time: number, bodies: (Pose|undefined)[]) {
    this.players.forEach(({score},i)=>score.update(track,time,bodies[i]))
  }

  finish(track: Track | null, duration: number, active: boolean, interrupted: boolean) {
    if (active) this.update(track,duration,[])
    const partial = interrupted || this.start > duration/2
    const results = this.players.filter(({score})=>score.visibleSeconds >= .5)
      .map(({name,score})=>({
        name, points:score.points, best:score.best, rating:Math.floor(this.rating(score.points,duration)),
      })).sort((a,b)=>b.points-a.points)
    return {results,partial,duo:this.players.length===2}
  }
}
