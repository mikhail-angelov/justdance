export type Song = {
  id: string, title: string, artist: string, youtube?: string, rutube?: string, rutubeKey?: string,
  start: number, rutubeStart?: number, duration: number, original?: boolean, base?: string, local?: string, video?: string,
  preview?: string, trackUrl?: string, coverUrl?: string, hls?: string, r2?: {video:string, preview?:string | null},
  level: number, personal?: boolean, freestyle?: boolean, pending?: boolean, submissionId?: string
  fitness?: boolean, device?: boolean
}

type Point = [number, number, number]
export type Pose = Point[]
export type Track = { fps: number, frames: (Pose | null)[], extras?: Pose[][] }

export type HighScore = {name:string, points:number, virtual?:boolean, slot?:number}
export type Standings = {leader:HighScore, total:number, cutoff:number, bestRank?:number}
