import type { Song } from '../types'
import type { Result } from './round'

export const restSeconds = 15
export const restVideoPath = '/fitness/rest-e0e297929e8309d984003a29040c5d17.mp4'

export function clock(seconds: number) {
  const value = Math.max(0, Math.round(seconds))
  return Math.floor(value/60)+':'+String(value%60).padStart(2,'0')
}

// A shuffled subset sum keeps whole dances and counts only the breaks between them.
export function plan(songs: Song[], minutes: number) {
  const pool = songs.filter(s=>!s.fitness && !s.personal && s.duration>0)
  for (let i=pool.length-1;i>0;i--) {
    const j = Math.floor(Math.random()*(i+1))
    ;[pool[i],pool[j]] = [pool[j],pool[i]]
  }
  const target = minutes*60 + restSeconds
  const limit = target + (minutes===5 ? 30 : 0)
  const choices: Song[][] = []
  choices[0] = []
  for (const song of pool) {
    const cost = Math.round(song.duration)+restSeconds
    for (let t=limit;t>=cost;t--) {
      if (!choices[t] && choices[t-cost]) choices[t] = [...choices[t-cost],song]
    }
  }
  const nearby = choices.filter((_,t)=>Math.abs(t-target)<=(minutes===5 ? 30 : 10))
  return nearby[Math.floor(Math.random()*nearby.length)] ?? choices.at(-1)!
}

export class Workout {
  queue: Song[]
  index = 0
  completed = 0
  excluded = 0
  elapsed = 0
  totals = new Map<string,Result>()
  failed: string[] = []
  storageFailed = false

  constructor(queue: Song[]) { this.queue = queue }

  get progress() { return (this.index+1)+' / '+this.queue.length }

  get duration() {
    return this.queue.reduce((sum,song)=>sum+song.duration,0) + (this.queue.length-1)*restSeconds
  }

  add(results: Result[]) {
    for (const result of results) {
      const current = this.totals.get(result.name)
      if (!current) this.totals.set(result.name,{...result})
      else {
        current.points += result.points
        current.best = Math.max(current.best,result.best)
      }
    }
  }
}
