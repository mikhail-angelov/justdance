import type {HighScore, Standings} from '../types'

export type Board = {rows:HighScore[], summary:Standings, pending:({name:string,points:number}|null)[]}
type Dancer = {slot:number, points:number, previous:number}

export function standing({slot,points,previous}:Dancer,{rows,summary,pending}:Board) {
  const others = rows.filter(row=>row.slot!==slot)
  const rank = (score:number)=>1+others.filter(row=>row.points>=score).length
  const own = rows.findIndex(row=>row.slot===slot)
  const already = own>=0 && rows[own].points>=points
  const position = already && rows[own].points===points ? own+1 : rank(points)
  const total = own<0 && !rows.some(row=>row.virtual) ? summary.total+1 : Math.max(summary.total,position)
  const climbedFrom = previous && points>previous && rank(previous)>position ? rank(previous) : 0
  const waiting = (pending[slot]?.points ?? 0)>=points && points>0
  const eligible = !already && !waiting && points>=summary.cutoff && points>=previous
  return {position,total,climbedFrom,waiting,already,eligible}
}

export function isPublished(board:Board,entry:HighScore) {
  return board.rows.some(row=>row.slot===entry.slot && row.name===entry.name && row.points===entry.points)
}
