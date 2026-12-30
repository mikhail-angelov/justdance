import type {HighScore, Song, Standings} from '../types'
import type {Result} from './round'
import {isPublished, standing, type Board} from './standings'
import {songCover} from './covers'
import {ApiError, post, read, songs} from './library'

type Profile = {key?:string, name?:string}
const profileKey = (slot:number) => 'move.dancer.'+slot
const profiles = [0,1].map(slot=>read<Profile>(profileKey(slot),{}))
const keys = () => profiles.map(profile=>profile.key)
const standings = new Map<string,{request:number,summary:Standings}>()
let nextRequest = 0
const personalKey = (id:string, slot:number) => 'move.best.'+id+'.'+slot
const format = (n:number) => n.toLocaleString(UI.lang)
const gap = (n:number) => UI.gap.replace('{points}',format(n))
const place = (rank:number,total:number) => UI.place.replace('{rank}',format(rank)).replace('{total}',format(total))

function button(label:string, action:()=>void) {
  const b = document.createElement('button')
  b.type = 'button'
  b.textContent = label
  b.onclick = action
  return b
}

function badge(id:string) {
  const summary = standings.get(id)?.summary
  if (!summary) return ''
  const {bestRank,cutoff,total} = summary
  if (bestRank===1) return '👑 '+UI.champion
  if (bestRank && bestRank<=3) return '🏅 '+UI.topThree
  if (bestRank && bestRank<=Math.floor(total/10)) return UI.topTen
  const best = Math.max(...profiles.map((_,slot)=>read(personalKey(id,slot),0)))
  return best>0 && best<cutoff ? gap(cutoff-best) : ''
}

export function scoreBadge(id:string) {
  const label = document.createElement('span')
  label.className = 'score-badge'
  label.dataset.song = id
  label.textContent = badge(id)
  return label
}

function updateBadges() {
  for (const label of document.querySelectorAll<HTMLElement>('.score-badge')) {
    label.textContent = badge(label.dataset.song!)
  }
}

export function restoreBadges() {
  if (profiles.some(p=>p.key) || songs.some(song=>read(personalKey(song.id,0),0) || read(personalKey(song.id,1),0))) {
    void refreshStandings().catch(()=>{})
  }
}

function remember(request:number,id:string,summary:Standings) {
  if ((standings.get(id)?.request ?? 0)<request) standings.set(id,{request,summary})
}

async function refreshStandings() {
  const request = ++nextRequest
  const response = await post('scores/board',{keys:keys()})
  const data:Record<string,Standings> = await response.json()
  for (const [id,summary] of Object.entries(data)) remember(request,id,summary)
  updateBadges()
}

async function loadBoard(id:string) {
  const request = ++nextRequest
  const response = await post('scores/board',{id,keys:keys()})
  const board:Board = await response.json()
  remember(request,id,board.summary)
  updateBadges()
  return board
}

function unavailable(root:HTMLElement, retry:()=>void) {
  root.replaceChildren(UI.boardUnavailable,' ',button(UI.retryBoard,retry))
}

function dancer(score:HighScore) {
  return score.name + (score.virtual ? ' ✦' : score.slot!==undefined ? ' · '+UI.yourEntry : '')
}

function confetti(panel:HTMLElement) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  for (let i=0;i<24;i++) {
    const piece = document.createElement('i')
    piece.style.left = (i+1)*4+'%'
    piece.style.background = ['#ff622b','#6535a8','#ff83cc','#1d9e86'][i%4]
    panel.append(piece)
    piece.animate([{transform:'translateY(-1em)'},{transform:'translateY(8em) rotate(480deg)',opacity:0}],
      {duration:850+Math.random()*600,delay:Math.random()*250,fill:'both'}).onfinish = ()=>piece.remove()
  }
}

export async function showHall(root:HTMLElement, play:(song:Song)=>void, selected?:Song) {
  const panel = document.createElement('div')
  panel.className = 'hall'
  root.replaceChildren(panel)
  panel.textContent = UI.loading
  const back = () => showHall(root,play)
  try {
    if (selected) {
      const {rows,summary,pending} = await loadBoard(selected.id)
      const title = document.createElement('h3')
      title.textContent = selected.title
      const start = button(UI.beatScore,()=>play(selected))
      start.className = 'primary'
      panel.replaceChildren(button('← '+UI.hall,back),title,start)
      for (const entry of pending) {
        if (!entry) continue
        const own = document.createElement('small')
        own.className = 'playback-tip'
        own.textContent = UI.scorePending+' · '+entry.name+' · '+format(entry.points)+UI.pts
        panel.append(own)
      }
      const list = document.createElement('ol')
      list.className = 'leaders'
      for (const [i,entry] of rows.entries()) {
        const row = document.createElement('li')
        if (entry.slot!==undefined) row.className = 'mine'
        const rank = document.createElement('b')
        rank.textContent = ['🥇','🥈','🥉'][i] ?? String(i+1)
        const points = document.createElement('strong')
        points.textContent = format(entry.points)
        row.append(rank,dancer(entry),points)
        list.append(row)
      }
      if (summary.bestRank) panel.append(UI.yourEntry+' · '+place(summary.bestRank,summary.total))
      panel.append(list)
    } else {
      await refreshStandings()
      panel.replaceChildren()
      for (const song of songs) {
        const summary = standings.get(song.id)?.summary
        if (!summary || song.personal) continue
        const row = button('',()=>showHall(root,play,song))
        row.className = 'hall-song'
        const cover = songCover(song,panel.childElementCount)
        const title = document.createElement('b')
        title.textContent = song.title
        const leader = document.createElement('small')
        leader.textContent = '🥇 '+dancer(summary.leader)+' · '+format(summary.leader.points)
        row.append(cover,title,leader)
        panel.append(row)
      }
    }
    const note = document.createElement('small')
    note.textContent = UI.rivals
    panel.prepend(note)
    if (panel.isConnected) root.closest('dialog')!.scrollTop = 0
  } catch {
    unavailable(panel,()=>showHall(root,play,selected))
  }
}

async function sendScore(id:string,slot:number,entry:{name:string,points:number}) {
  try {
    const response = await post('scores',{id,keys:keys(),slot,...entry})
    if (response.status===202) return 'queued'
    void loadBoard(id).catch(()=>{})
    return 'published'
  } catch (error) {
    // The server may have committed the score before the response was lost.
    if (error instanceof TypeError || (error instanceof ApiError && (error.status===409 || error.status>=500))) {
      const current = await loadBoard(id).catch(()=>null)
      if (!current) return 'unknown'
      if (isPublished(current,{slot,...entry})) return 'published'
      const waiting = current.pending[slot]
      if (waiting?.name===entry.name && waiting.points===entry.points) return 'queued'
      if (error instanceof ApiError && error.code==='scoreChanged') return 'rejected'
      return 'unknown'
    }
    throw error
  }
}

function publication(song:Song, slot:number, points:number) {
  const profile = profiles[slot]
  const form = document.createElement('form')
  form.className = 'publish'
  const name = document.createElement('input')
  name.required = true
  name.maxLength = 20
  name.setAttribute('autocomplete','nickname')
  name.placeholder = name.ariaLabel = UI.nickname
  name.value = profile.name || ''
  name.hidden = !!profile.name
  const edit = button((profile.name || '')+' ✎',()=>{
    edit.hidden = true
    name.hidden = false
    name.focus()
    name.select()
  })
  edit.title = UI.editName
  edit.hidden = !name.hidden
  const status = document.createElement('small')
  status.setAttribute('role','status')
  status.textContent = UI.publicScore
  const submit = document.createElement('button')
  submit.textContent = UI.publish
  submit.className = 'primary'
  const skip = button(UI.skipPublish,()=>{
    if (name.value.trim()) saveName()
    form.remove()
  })
  function saveName() {
    profile.name = name.value.trim()
    try { localStorage.setItem(profileKey(slot),JSON.stringify(profile)) }
    catch { return false }
    return true
  }
  name.onkeydown = e=>{
    if (e.isComposing || (e.key!=='Enter' && e.key!=='Select')) return
    e.preventDefault()
    if (!e.repeat) submit.focus()
  }
  form.append(edit,name,status,submit,skip)
  form.onsubmit = async e=>{
    e.preventDefault()
    if (submit.disabled) return
    submit.disabled = true
    skip.disabled = true
    name.readOnly = true
    edit.disabled = true
    status.textContent = UI.sending
    try {
      profile.key ??= crypto.randomUUID()
      const entry = {name:name.value.trim(),points}
      const saved = saveName()
      const result = await sendScore(song.id,slot,entry)
      if (result==='unknown') throw Error(UI.scoreUnavailable)
      if (result==='rejected') return form.replaceChildren(UI.scoreChanged)
      const message = result==='published' ? UI.scorePublished : UI.scoreSent
      form.replaceChildren(entry.name+' · '+message+(saved ? '' : ' '+UI.nameStorage))
    } catch (error) {
      status.textContent = (error as Error).message
      submit.disabled = skip.disabled = name.readOnly = edit.disabled = false
    }
  }
  return form
}

function describePlace(dancer:{points:number,slot:number,previous:number},board:Board) {
  const {points,previous} = dancer
  const {summary} = board
  const {position,total,climbedFrom,waiting,already,eligible} = standing(dancer,board)
  const climb = climbedFrom ? UI.climb.replace('{from}',format(climbedFrom)).replace('{to}',format(position))+' ' : ''
  const hint = waiting ? UI.scorePending : already ? UI.alreadyBest : points<summary.cutoff ? gap(summary.cutoff-points)
    : points<previous ? UI.belowBest.replace('{points}',format(previous)) : '🏆 '+UI.topTen
  return {position:place(position,total),eligible,hint:climb+hint}
}

export async function showPlaces(root:HTMLElement,song:Song,results:(Result & {slot:number})[],openHall:()=>void) {
  if (song.personal || !song.duration) return
  const panel = document.createElement('section')
  panel.className = 'places'
  root.append(panel)
  const dancers = results.map(({name,points,slot})=>{
    const key = personalKey(song.id,slot)
    const previous = read<number>(key,0)
    if (points>previous) {
      try { localStorage.setItem(key,String(points)) } catch {}
    }
    return {slot,name,points,previous}
  })
  async function load() {
    panel.textContent = UI.loading
    try {
      const initial = await loadBoard(song.id)
      panel.replaceChildren()
      if (dancers.length>1) {
        const note = document.createElement('small')
        note.textContent = UI.duoPlaces
        panel.append(note)
      }
      for (const dancer of dancers) {
        const card = document.createElement('div')
        const title = document.createElement('strong')
        const hint = document.createElement('small')
        card.append(title,hint)
        panel.append(card)
        const {position,eligible,hint:message} = describePlace(dancer,initial)
        title.textContent = (results.length>1 ? dancer.name+' · ' : '') + position
        hint.textContent = message
        if (eligible) {
          card.append(publication(song,dancer.slot,dancer.points))
          if (panel.isConnected) confetti(card)
        }
      }
      panel.append(button(UI.hall,openHall))
    } catch {
      unavailable(panel,load)
    }
  }
  await load()
}
