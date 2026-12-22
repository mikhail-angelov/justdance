import type { Song, Track } from '../types'
import type { Framing } from './framing'
import { Round } from './round'

type Phase = 'catalog' | 'permission' | 'countdown' | 'ready' | 'dance' | 'preview' | 'rest'
export type Players = 0 | 1 | 2
export type DebugOption = 'debug' | 'camera' | 'reference'

export type State = Readonly<{
  phase: Phase
  players: Players
  song: Song
  session: number
  seconds: number
  paused: boolean
  started: boolean
  track: Track | null
  trackFailed: boolean
  framing: readonly Framing[]
  round?: Round
  interruptedAt: number | null
  debug: boolean
  camera: boolean
  reference: boolean
}>

export type Action =
  | {type:'mode', players: Players}
  | {type:'open', song: Song, preview: boolean}
  | {type:'rest', song: Song, seconds: number}
  | {type:'next', preview: boolean}
  | {type:'track', track: Track | null}
  | {type:'framing', hints: readonly Framing[]}
  | {type:'score', time: number}
  | {type:'watch', time: number}
  | {type:'toggle', option: DebugOption}
  | {type:'close' | 'camera' | 'tick' | 'play' | 'started' | 'pause' | 'resume' | 'reconnect'}

export const initialSession = {
  seconds: 10, paused: false, started: false, track: null, trackFailed: false,
  round: undefined, interruptedAt: null, framing: [],
}

export const inPlayer = (s: State) => s.phase === 'dance' || s.phase === 'preview'
export const hasCamera = (s: State) => s.phase === 'countdown' || s.phase === 'ready' || s.phase === 'dance'

export function reduce(s: State, action: Action): State {
  switch (action.type) {
    case 'mode':
      return s.phase === 'catalog' ? {...s, players:action.players} : s
    case 'open':
      return {...s, ...initialSession, session:s.session+1, song:action.song,
        phase:action.preview || !s.players ? 'preview' : 'permission'}
    case 'rest':
      return {...s, ...initialSession, session:s.session+1, song:action.song, seconds:action.seconds, phase:'rest'}
    case 'next':
      return s.phase==='rest' ? {...s, paused:false, phase:action.preview ? 'preview' : 'dance'} : s
    case 'close':
      return {...s, ...initialSession, session:s.session+1, phase:'catalog'}
    case 'camera':
      return s.phase === 'permission' ? {...s, phase:'countdown'} : s
    case 'tick':
      return (s.phase === 'countdown' || s.phase === 'rest') && s.seconds > 1 ? {...s, seconds:s.seconds-1} : s
    case 'play':
      return s.phase === 'countdown' || s.phase === 'ready' ? {...s, phase:'dance'} : s
    case 'started':
      return s.phase === 'dance' ? {...s, started:true} : s
    case 'pause':
      if (s.phase === 'countdown') return {...s, phase:'ready'}
      return inPlayer(s) || s.phase==='rest' ? {...s, paused:true} : s
    case 'resume':
      if (s.phase === 'ready') return {...s, phase:'countdown'}
      return inPlayer(s) || s.phase==='rest' ? {...s, paused:false} : s
    case 'track':
      return {...s, track:action.track, trackFailed:!action.track}
    case 'framing':
      return hasCamera(s) ? {...s, framing:action.hints} : s
    case 'score':
      if (s.phase !== 'dance' || !s.started || s.round || (!s.track && !s.song.freestyle)) return s
      return {...s, round:new Round(s.players,action.time)}
    case 'watch':
      if (s.phase === 'catalog') return s
      return {...s, phase:'preview', framing:[], interruptedAt:s.started ? action.time : null}
    case 'reconnect':
      return s.phase === 'preview' && s.interruptedAt !== null ? {...s, phase:'dance'} : s
    case 'toggle':
      return {...s, [action.option]:!s[action.option]}
  }
}
