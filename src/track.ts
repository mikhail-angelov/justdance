import type { Track } from './types.ts'

export function validTrack(track: Track | undefined): track is Track {
  const pose = (p: unknown) => Array.isArray(p) && p.length === 12 &&
    p.every(point => Array.isArray(point) && point.length === 3 && point.every(Number.isFinite))
  return !!track && Number.isFinite(track.fps) && track.fps >= 1 && track.fps <= 60 &&
    Array.isArray(track.frames) && track.frames.length > 0 && track.frames.length <= 72000 &&
    track.frames.some(Boolean) && track.frames.every(p => p === null || pose(p)) &&
    (track.extras === undefined || Array.isArray(track.extras) && track.extras.length === track.frames.length &&
      track.extras.every(row => Array.isArray(row) && row.length <= 5 && row.every(pose)))
}
