import type { Song, Pose } from '../types'
import '@fontsource/anton/latin-400.css'
import '@fontsource-variable/golos-text'
import './style.css'
import { createElement, createIcons, Music2, Smartphone, Settings, Plus, LockKeyhole, ScanLine, PersonStanding, Video, Trophy, CircleHelp, MessageCircle, Maximize, Minimize, Volume2, VolumeX, UserRound, UsersRound, Play, CirclePlay, Pause, X } from 'lucide'
import { playback } from './playback'
import { remoteEnabled, setupRemote, setRemoteEnabled, tvMode } from './remote'
import { catalog, renderCatalog, playSetupSample, stopSample, showFitness, trackHash } from './catalog'
import { clock, restSeconds, Workout } from './fitness'
import { showHall, showPlaces } from './hall'
import { assetOrigin, songs, loadTrack, read, post, useServerCatalog } from './library'
import { event, openReferral, reportProgress } from './metrics'
import { unlockSound, celebrate, countdownBurst, resultStars, stopEffects } from './effects'
import './admin'
import { drawCamera, drawSkeletons } from './poses'
import { FramingGuide, framingText } from './framing'
import { coachesAt } from './scoring'
import type { Round, Result } from './round'
import { reduce, initialSession, hasCamera, inPlayer, type Action, type State, type Players } from './state'
import videoCache from './video-cache?worker&url'
import type { setupPhone } from '../phone/host'

const loadPhone = () => import('../phone/host')

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register(videoCache).catch(error=>console.warn(UI.cacheError,error))
}

const el = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const home = el('#home'), setup = el('#setup'), stage = el('#stage')
const clip = playback(finish, problem, ()=>state.phase === 'dance')
const camera = el<HTMLVideoElement>('#camera')
const dialog = el<HTMLDialogElement>('#modal'), content = el('#content')
const canvas = el<HTMLCanvasElement>('#monitor canvas'), feed = el<HTMLCanvasElement>('#feed')
const debugMode = el<HTMLInputElement>('#debug-mode')
const debugButton = el('#debug')
const debugOptions = el('#debug-options')
const showCamera = el<HTMLButtonElement>('#debug-camera')
const showReference = el<HTMLButtonElement>('#debug-reference')
const setupActions = el('#setup-actions')
const join = el('#join')
const pauseStart = el<HTMLButtonElement>('#pause-start')
const continueButton = el<HTMLButtonElement>('#continue')
const reference = el<HTMLCanvasElement>('#reference')
let referenceFrame = 0
const status = el('#status'), meters = el('#meters'), countdown = el('#countdown')
const pause = el('#break')
const restVideo = el<HTMLVideoElement>('#rest-video')
const restSource = restVideo.dataset.src
restVideo.hidden = !restSource
restVideo.onerror = () => {
  if (!restSource || restVideo.getAttribute('src')!==restSource) return
  restVideo.src = restSource+'?public=1'
  if (state.phase==='rest' && !state.paused) void playRest()
}
const retryModel = el<HTMLButtonElement>('#retry-model')
const reconnect = el<HTMLButtonElement>('#reconnect')
let worker: Worker | undefined
let phone: ReturnType<typeof setupPhone> | undefined
let roundStartedAt = 0
let previewOnReturn = false
let modelPlayers = 0
let modelTimeout = 0
let timer = 0
let restEndsAt = 0
let restPausedAt = 0
let workout: Workout | undefined
let progressTimer = 0
let captureId = 0
let guide = new FramingGuide()

let state: State = {
  ...initialSession, phase:'catalog', session:0, song:songs[0],
  players:tvMode ? 0 : read<number>('move.players',1) === 2 ? 2 : 1,
  debug:false, camera:read('move.debug-camera',true), reference:read('move.debug-reference',true),
}

async function playRest() {
  if (!restSource || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  restVideo.muted = false
  try { await restVideo.play() }
  catch (error) {
    if (!(error instanceof DOMException) || error.name!=='NotAllowedError' || state.phase!=='rest' || state.paused) return
    restVideo.muted = true
    await restVideo.play().catch(()=>{})
  }
}

function dispatch(action: Action) {
  const previous = state
  state = reduce(state,action)
  if (state === previous) return
  if (state.phase==='rest' && previous.phase!=='rest') {
    if (restSource && restVideo.error) restVideo.src = restSource
    if (restSource) restVideo.currentTime = 0
    restEndsAt = performance.now() + restSeconds*1000
  }
  if (state.phase==='rest' && previous.phase==='rest' && state.paused!==previous.paused) {
    if (state.paused) restPausedAt = performance.now()
    else restEndsAt += performance.now() - restPausedAt
  }
  const phaseChanged = state.phase!==previous.phase || state.paused!==previous.paused
  if (phaseChanged) {
    if (state.phase==='rest' && !state.paused) void playRest()
    else if (previous.phase==='rest') restVideo.pause()
  }
  if (state.round !== previous.round) {
    if (state.round) roundStartedAt = performance.now()
    renderMeters(state.round)
  }
  if (action.type === 'framing') return renderFraming()
  if (action.type !== 'tick') renderState()
  if (tvMode && phaseChanged) {
    if (state.phase==='countdown') el('#start-now').focus()
    if (state.phase==='ready') continueButton.focus()
    if (inPlayer(state)) el(state.paused ? '#resume' : '#pause').focus()
  }
}

function renderState() {
  const { phase, players, paused, interruptedAt } = state
  el('#solo').ariaPressed = String(players === 1)
  el('#duo').ariaPressed = String(players === 2)
  el('#preview').ariaPressed = String(players === 0)
  home.hidden = phase !== 'catalog'
  stage.hidden = !inPlayer(state)
  setup.hidden = inPlayer(state) || phase === 'catalog' || phase === 'rest'
  el('#rest').hidden = phase !== 'rest'
  el('#routine').hidden = !workout
  el('#hold-rest').textContent = paused ? UI.resume : UI.pause
  setupActions.hidden = phase !== 'ready' && phase !== 'countdown'
  countdown.hidden = pauseStart.hidden = phase !== 'countdown'
  continueButton.hidden = phase !== 'ready'
  pause.hidden = !paused || phase === 'rest'
  el('#pause').hidden = !tvMode && phase !== 'dance' && interruptedAt === null
  el('#bar').hidden = meters.hidden = phase !== 'dance'
  reconnect.hidden = phase !== 'preview' || interruptedAt === null || state.trackFailed || !worker
  join.hidden = phase !== 'preview' || !!history.state?.fromMenu || interruptedAt !== null || state.trackFailed
  if (hasCamera(state)) renderFraming()
  clip.syncControls()
  syncDebug()
}

function mode(players: Players) {
  dispatch({type:'mode',players})
  if (players) {
    try { localStorage.setItem('move.players', String(players)) } catch {}
  }
}
renderState()
el('#solo').onclick = () => mode(1)
el('#duo').onclick = () => mode(2)
el('#preview').onclick = () => mode(0)
function joinTrack(players: 1 | 2) {
  const song = state.song
  resetGame()
  mode(players)
  startSong(song)
}
el('#join-solo').onclick = () => joinTrack(1)
el('#join-duo').onclick = () => joinTrack(2)

function selectSong(song: Song) {
  showFitness(!!song.fitness)
  history.pushState({fromMenu:true, count:state.players},'',trackHash(song))
  startSong(song)
}

function startWorkout(next: Workout) {
  if (!next.queue.length) return
  history.pushState({fromMenu:true, count:state.players, queue:next.queue.map(s=>s.id)},'','#fitness')
  workout = next
  startSong(next.queue[0])
}

function openLocation() {
  if (state.phase !== 'catalog') resetGame()
  const song = songs.find(s=>trackHash(s)===location.hash)
  openReferral(song)
  if (location.hash==='#fitness') {
    showFitness(true)
    if (history.state?.queue) {
      const queue = history.state.queue.flatMap((id:string)=>songs.filter(song=>song.id===id))
      if (queue.length) {
        mode(history.state.count)
        workout = new Workout(queue)
        return startSong(queue[0])
      }
    }
  }
  if (!location.hash.startsWith('#track/')) return renderCatalog()
  if (!song) {
    history.replaceState(null,'',location.pathname+location.search)
    el('#library-note').textContent = UI.unknownTrack
    return renderCatalog()
  }
  // Shared links open in preview without asking the visitor for camera access.
  if (history.state?.fromMenu) mode(history.state.count)
  showFitness(!!song.fitness)
  startSong(song,!history.state?.fromMenu)
}

function setupGuide() {
  const page = document.querySelector<HTMLElement>('[data-guide]')?.dataset.guide
  if (!page) return
  const duo = page==='/dance-for-two'
  function choose(preview:boolean) {
    showFitness(!duo)
    mode(preview ? 0 : duo ? 2 : 1)
    if (page==='/morning-workout') {
      const song = songs.find(s=>s.id==='utrennyaya-zaryadka' && s.fitness)
      if (song) return selectSong(song)
      el('#library-note').textContent = UI.unknownTrack
    }
    renderCatalog()
    const library = el('.library')
    library.focus({preventScroll:true})
    library.scrollIntoView()
  }
  if (!location.hash) {
    if (!tvMode) dispatch({type:'mode',players:duo ? 2 : 1})
    showFitness(!duo)
  }
  for (const id of ['guide-play','guide-watch']) {
    const button = el<HTMLButtonElement>('#'+id)
    button.disabled = false
    button.onclick = ()=>choose(id==='guide-watch')
  }
}

catalog(selectSong,startWorkout).then(()=>{
  setupGuide()
  window.addEventListener('popstate',openLocation)
  openLocation()
})
createIcons({ icons: { Music2, Smartphone, Settings, Plus, LockKeyhole, ScanLine, PersonStanding, Video, Trophy, CircleHelp, MessageCircle, Maximize, Volume2, VolumeX, UserRound, UsersRound, Play, CirclePlay, Pause, X } })
const fullButtons = document.querySelectorAll<HTMLButtonElement>('.full')
let dimTimer = 0
function revealTools() {
  if (!stage.classList.contains('expanded')) return
  stage.classList.remove('idle')
  clearTimeout(dimTimer)
  dimTimer = window.setTimeout(() => stage.classList.add('idle'), 2000)
}

function syncFullscreen(expanded = !!document.fullscreenElement) {
  stage.classList.toggle('expanded', expanded)
  for (const button of fullButtons) {
    button.title = expanded ? UI.exitFull : UI.full
    button.ariaLabel = button.title
    button.replaceChildren(createElement(expanded ? Minimize : Maximize, {class:'lucide', 'aria-hidden':'true'}))
  }
  revealTools()
}

async function toggleFullscreen() {
  if (document.fullscreenElement) return document.exitFullscreen()
  if (stage.classList.contains('expanded')) return syncFullscreen(false)
  try {
    await document.documentElement.requestFullscreen()
  } catch {
    // Keep the video edge-to-edge within the viewport when native fullscreen is unavailable.
    if (!stage.hidden) syncFullscreen(true)
  }
}

el('header .full').hidden = !document.fullscreenEnabled
fullButtons.forEach(button => button.onclick = toggleFullscreen)
document.addEventListener('fullscreenchange', () => syncFullscreen())
stage.addEventListener('pointermove', revealTools)
stage.addEventListener('pointerdown', revealTools)

el('#again').after(el('header .sponsor').cloneNode(true))
function show(title: string, results = false) {
  stopSample()
  el('#modal h2').textContent = title
  content.replaceChildren()
  dialog.classList.toggle('results',results)
  el('#again').hidden = !results
  dialog.showModal()
  if (results) el('#again').focus({preventScroll:true})
}
el('#settings').onclick = ()=>{
  stopSample()
  el<HTMLDialogElement>('#settings-dialog').showModal()
}
el('#help').onclick = () => {
  show(UI.help)
  content.append(el<HTMLTemplateElement>('#instructions').content.cloneNode(true),el('.guide-links').cloneNode(true))
  const remote = el<HTMLInputElement>('#tv-mode')
  remote.checked = remoteEnabled
  remote.onchange = () => {
    const wasTvMode = tvMode
    setRemoteEnabled(remote.checked)
    if (tvMode===wasTvMode) return
    if (tvMode) mode(0)
    useServerCatalog(tvMode)
    renderCatalog()
  }
}
const support = el<HTMLDialogElement>('#support-dialog')
const supportForm = support.querySelector('form')!
const sent = el('#support-dialog [role=status]')
el('#support').onclick = () => {
  stopSample()
  sent.hidden = true
  supportForm.hidden = false
  support.showModal()
}
supportForm.onsubmit = async e => {
  e.preventDefault()
  if (supportForm.inert) return
  const output = supportForm.querySelector('output')!
  const submit = supportForm.querySelector('button')!
  output.textContent = ''
  supportForm.inert = true
  submit.textContent = UI.sending
  try {
    await post('support',Object.fromEntries(new FormData(supportForm)))
    supportForm.reset()
    supportForm.hidden = true
    sent.hidden = false
    support.querySelector('button')!.focus()
  } catch (error) {
    output.textContent = error instanceof TypeError ? UI.noConnection : (error as Error).message
  } finally {
    supportForm.inert = false
    submit.textContent = UI.send
  }
}
el('#close').onclick = () => dialog.close()
dialog.onclick = e => { if (e.target === dialog) dialog.close() }

function duoKey(song: Song) { return 'move.' + song.id + '.duo.rated' }
function soloKey(song: Song) { return 'move.' + song.id + '.stars' }
function stars(score: number) {
  const meter = document.createElement('div')
  meter.className = 'stars'
  meter.textContent = '★★★★★'
  fillStars(meter, score)
  return meter
}

function fillStars(meter: HTMLElement, value: number) {
  meter.style.setProperty('--earned', Math.min(100, value * 20) + '%')
  meter.setAttribute('aria-label', Math.min(5, Math.floor(value)) + UI.stars)
}

function records(song: Song): Result[] {
  return read<Result[]>(duoKey(song),[])
}
function showSoloResult({points,rating}: Result) {
  show(UI.result,true)
  const panel = document.createElement('div')
  panel.className = 'result-score'
  const label = document.createElement('span')
  label.textContent = UI.points
  const total = document.createElement('strong')
  total.textContent = points.toLocaleString(UI.lang)
  const grade = document.createElement('div')
  grade.className = 'result-rating'
  const meter = stars(rating)
  meter.setAttribute('aria-hidden','true')
  grade.append(meter, rating+' / 5')
  grade.setAttribute('role','img')
  grade.setAttribute('aria-label',rating+UI.stars)
  panel.append(label,total,grade)
  content.append(panel)
  resultStars(panel)
}

function list(rows: Result[]) {
  rows.forEach(({ name, points, best }, index) => {
    const row = document.createElement('div')
    row.className = 'row'
    const label = document.createElement('b')
    label.textContent = (index + 1) + '. ' + name
    const total = document.createElement('strong')
    total.textContent = points.toLocaleString(UI.lang) + UI.pts
    const combo = document.createElement('span')
    combo.textContent = UI.streakBest + best
    row.append(label, total, combo)
    content.append(row)
  })
}
el('#ranking').onclick = () => showRecords()
function showRecords(selected?:Song) {
  show(UI.records)
  const tabs = document.createElement('div')
  tabs.className = 'score-tabs'
  const mine = document.createElement('button')
  const hall = document.createElement('button')
  mine.textContent = UI.myRecords
  hall.textContent = UI.hall
  const panel = document.createElement('div')
  tabs.append(mine,hall)
  content.append(tabs,panel)
  function choose(publicScores:boolean,song?:Song) {
    mine.ariaPressed = String(!publicScores)
    hall.ariaPressed = String(publicScores)
    panel.replaceChildren()
    if (publicScores) void showHall(panel,s=>{
      if (!state.players) mode(1)
      selectSong(s)
    },song)
    else showPersonal(panel)
  }
  mine.onclick = () => choose(false)
  hall.onclick = () => choose(true)
  choose(!!selected,selected)
}

function showPersonal(panel:HTMLElement) {
  const top = songs.flatMap(song => {
    const solo = read<number|null>(soloKey(song),null)
    const duo = records(song)[0]
    if (solo === null && !duo) return []
    const duoStars = duo?.rating ?? 0
    return [{song, solo, duo, score:Math.max(solo ?? 0,duoStars)}]
  }).sort((a,b)=>b.score-a.score || a.song.title.localeCompare(b.song.title,UI.lang)).slice(0,10)
  if (!top.length) {
    panel.textContent = UI.firstScore
    return
  }
  const ranking = document.createElement('ol')
  ranking.className = 'ranking'
  for (const {song,solo,duo,score} of top) {
    const row = document.createElement('li')
    const title = document.createElement('b')
    title.textContent = song.title
    const details = document.createElement('small')
    details.textContent = [
      solo !== null ? UI.solo+solo+UI.outOf : '',
      duo ? UI.duo+duo.points.toLocaleString(UI.lang)+UI.pts : '',
    ].filter(Boolean).join(' · ')
    row.append(title,stars(score),details)
    ranking.append(row)
  }
  panel.append(ranking)
}
function saveResult(song: Song, results: Result[], duo: boolean) {
  try {
    if (duo) {
      const best = [...records(song), ...results].sort((a,b)=>b.rating-a.rating || b.points-a.points)
      localStorage.setItem(duoKey(song), JSON.stringify(best.slice(0,10)))
    } else {
      localStorage.setItem(soloKey(song), String(Math.max(results[0].rating,read(soloKey(song),0))))
    }
    return true
  } catch { return false }
}

function finish() {
  const {song:selected, round, track, interruptedAt} = state
  const game = state.phase === 'dance'
  const result = round?.finish(track,clip.duration,game,interruptedAt !== null)
  if (workout) {
    workout.completed++
    let message = selected.title
    if (result && !result.partial && result.results.length===state.players) {
      workout.add(result.results)
      if (!saveResult(selected,result.results,result.duo)) workout.storageFailed = true
      const points = result.results.map(r=>r.name+' '+r.points.toLocaleString(UI.lang)+UI.pts)
      return advance('finish',[message,...points].join(' · '))
    }
    if (game || result) {
      const note = !result ? UI.noScore : !result.results.length ? UI.noPlayers : result.partial ? UI.partial : UI.noSecond
      message += ' · '+note
      workout.excluded++
    }
    return advance('untracked',message)
  }
  exit(result?.results.length && !result.partial ? 'finish' : 'untracked')
  if (!result && !game) return
  if (!result?.results.length) {
    show(result ? UI.noPlayers : UI.noScore,true)
    content.textContent = UI.checkCamera
    return
  }
  const {results,partial,duo} = result
  const incompleteDuo = duo && results.length===1
  if (partial || incompleteDuo) {
    show(UI.personalResult,true)
    list(results)
    content.append(partial ? UI.partial :
      UI.noSecond)
    return
  }
  if (!duo) showSoloResult(results[0])
  else {
    show(results[0].points === results[1].points ? UI.tie : UI.results, true)
    list(results)
  }
  if (!saveResult(selected,results,duo)) content.append(UI.scoreStorage)
  void showPlaces(content,selected,results,()=>showRecords(selected))
}

function endWorkout(reason: 'exit'|'finish'|'untracked'|'failed' = 'exit') {
  const done = workout
  if (!done) return
  if (reason==='exit' && inPlayer(state)) done.elapsed += clip.currentTime
  exit(reason)
  show(UI.workoutResult)
  const summary = document.createElement('p')
  summary.textContent = UI.completed+' '+done.completed+' / '+done.queue.length+' · '+UI.workoutTime+' '+clock(done.elapsed)
  content.append(summary)
  list([...done.totals.values()].sort((a,b)=>b.points-a.points))
  const notes = [done.excluded && UI.excluded+' '+done.excluded,
    done.failed.length && UI.workoutFail+' · '+done.failed.join(', '),done.storageFailed && UI.scoreStorage]
  content.append(notes.filter(Boolean).join(' · '))
}

function advance(reason: 'finish'|'untracked'|'failed'|'exit', message: string) {
  if (!workout || !inPlayer(state)) return
  if (reason!=='exit') workout.elapsed += reason==='failed' ? clip.currentTime : clip.duration
  const next = workout.queue[++workout.index]
  if (!next) return endWorkout(reason)
  if (reason==='exit') workout.elapsed += clip.currentTime
  stopTrack(reason)
  // Invalidate in-flight pose frames without releasing the camera stream.
  captureId++
  dispatch({type:'rest',song:next,seconds:restSeconds})
  el('#track-warning').textContent = ''
  el('#last-result').textContent = message
  el('#next-title').textContent = next.title+' · '+workout.progress
  clip.preload(next)
  if (!next.freestyle) void prepareTrack(state.session)
  tick()
}

function nextSong() {
  if (state.phase!=='rest') return
  const tracking = phone?.active || !!camera.srcObject
  if (tracking && (state.trackFailed || (!worker && !phone?.active))) {
    watchOnly(state.trackFailed ? UI.trackFailed : UI.noTracking)
  }
  const preview = !camera.srcObject && !phone?.active
  dispatch({type:'next',preview})
  if (!preview) {
    guide = new FramingGuide()
    if (!phone?.active) startCapture()
  }
  openPlayer()
}

el('#skip-song').onclick = () => advance('exit',UI.skippedSong+' · '+state.song.title)
el('#finish-workout').onclick = el('#end-rest').onclick = () => endWorkout()
el('#hold-rest').onclick = togglePause
el('#next-now').onclick = nextSong

function stopCamera() {
  captureId++
  phone?.stop()
  const stream = camera.srcObject as MediaStream | null
  stream?.getTracks().forEach(t => t.stop())
  camera.srcObject = null
  drawCamera(canvas, [])
  drawCamera(feed, [])
}
function stopTrack(reason: 'exit'|'pagehide'|'finish'|'untracked'|'failed') {
  if (reason === 'failed' || (state.started && state.interruptedAt === null)) event(state.song,reason)
  clearTimeout(timer)
  clearInterval(progressTimer)
  stopEffects()
  clip.close()
}
function resetGame(reason: 'exit'|'pagehide'|'finish'|'untracked'|'failed' = 'exit') {
  if (state.phase === 'catalog') return
  if (!document.fullscreenElement && stage.classList.contains('expanded')) syncFullscreen(false)
  stopTrack(reason)
  workout = undefined
  stopCamera()
  dispatch({type:'close'})
  if (previewOnReturn) dispatch({type:'mode',players:0})
  previewOnReturn = false
}
function exit(reason?: 'exit'|'finish'|'untracked'|'failed') {
  resetGame(reason)
  if (history.state?.fromMenu) return history.back()
  history.replaceState(null,'',location.pathname+location.search)
  renderCatalog()
}
function leave() {
  if (workout && (inPlayer(state) || state.phase==='rest')) endWorkout()
  else exit()
}
document.querySelectorAll<HTMLButtonElement>('.exit').forEach(b => b.onclick = leave)
window.addEventListener('pagehide',()=>resetGame('pagehide'))
window.addEventListener('pageshow',e=>{ if (e.persisted) openLocation() })

function drawReference(previous = -1) {
  const {track} = state
  if (!track) return
  const time = clip.currentTime
  const index = Math.min(track.frames.length - 1, Math.round(time * track.fps))
  if (previous !== index) {
    drawSkeletons(reference, coachesAt(track, index))
  }
  referenceFrame = requestAnimationFrame(() => drawReference(index))
}

function syncDebug() {
  const {debug, track, song, phase} = state
  const anchor = inPlayer(state) ? debugButton : el('.setup-debug')
  if (anchor.nextElementSibling !== debugOptions) anchor.after(debugOptions)
  debugMode.checked = debug
  debugButton.ariaPressed = String(debug)
  showCamera.ariaPressed = String(state.camera)
  showReference.ariaPressed = String(state.reference)
  showReference.hidden = !!song.freestyle
  showCamera.hidden = phase === 'preview' || !!phone?.active
  debugOptions.hidden = !debug || (showCamera.hidden && showReference.hidden)
  camera.hidden = !!phone?.active || (debug && !state.camera)
  reference.hidden = !debug || !inPlayer(state) || !track || !state.reference
  feed.hidden = !debug || phase !== 'dance' || !state.round
  if (feed.hidden) drawCamera(feed, [])
  else {
    const size = camera.hidden ? reference : canvas
    if (feed.width !== size.width || feed.height !== size.height) {
      feed.width = size.width
      feed.height = size.height
    }
  }
  cancelAnimationFrame(referenceFrame)
  if (!reference.hidden && track) drawReference()
}
for (const [button,option] of [[showCamera,'camera'],[showReference,'reference']] as const) {
  button.onclick = () => {
    dispatch({type:'toggle',option})
    try { localStorage.setItem('move.'+button.id,String(state[option])) } catch {}
  }
}
debugMode.onchange = debugButton.onclick = () => dispatch({type:'toggle',option:'debug'})

function scoring() {
  return state.phase === 'dance' && !state.paused && !clip.paused ? state.round : undefined
}

function update(poses: Pose[], time: number | null, frame?: ImageBitmap) {
  const {players:count, track} = state
  const active = scoring()
  const { width, height } = canvas
  const bodies = Array.from({length: count}, (_,i) => poses.find(p => {
    const center = (p[0][0] + p[1][0]) / 2
    return count === 1 || (center < width / 2 ? 0 : 1) === i
  }))
  const hints = guide.update(bodies,width,height,state.framing,inPlayer(state))
  if (hints) dispatch({type:'framing',hints})
  if (!feed.hidden) {
    if (camera.hidden) drawSkeletons(feed, bodies, height)
    else if (frame) drawCamera(feed, bodies, frame)
  }
  if (!inPlayer(state)) {
    drawCamera(canvas, bodies)
  } else if (time !== null && active) {
    active.update(track,time,bodies)
    reportProgress(state.song,active)
    const hits: HTMLElement[] = []
    let star = false, strong = false
    active.players.forEach(({ score }, i) => {
      const meter = meters.children[i] as HTMLElement
      if (score.earned) {
        const reward = meter.querySelector('em')!
        reward.textContent = (score.accuracy >= 66 ? score.feedback+' ' : '') + '+' + score.earned
        if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
          reward.animate([{transform:'scale(1.13)'},{transform:'scale(1)'}],{duration:280})
        }
        if (count===1) star = Math.floor(active.rating(score.points,clip.duration)) >
          Math.floor(active.rating(score.points-score.earned,clip.duration))
        if (star || score.accuracy >= 66) hits.push(meter)
        strong ||= score.accuracy >= 85
      } else if (bodies[i] && score.accuracy===0) meter.querySelector('em')!.textContent = UI.move
      if (count === 1) {
        fillStars(meter.querySelector<HTMLElement>('.stars')!, active.rating(score.points,clip.duration))
        return
      }
      meter.querySelector('strong')!.textContent = score.points.toLocaleString(UI.lang)
      meter.querySelector('span')!.textContent = score.feedback ? score.feedback+' '+score.accuracy+'%' : '—'
      meter.querySelector('small')!.textContent = UI.streak + score.combo
    })
    if (hits.length) celebrate(hits,strong,star)
  }
}

function stopModel() {
  clearTimeout(modelTimeout)
  worker?.terminate()
  worker = undefined
  modelPlayers = 0
}

function modelFailed(message: string) {
  stopModel()
  retryModel.hidden = false
  if (hasCamera(state)) event(state.song,'model_failed')
  if (!inPlayer(state)) status.textContent = message
  if (state.phase === 'dance') watchOnly(message)
  else renderState()
}

function watchModelLoad() {
  clearTimeout(modelTimeout)
  modelTimeout = window.setTimeout(()=>modelFailed(UI.modelStopped),45000)
}

function startCapture() {
  if (!worker || !hasCamera(state) || !modelPlayers) return
  const count = state.players
  if (modelPlayers !== count) {
    modelPlayers = 0
    watchModelLoad()
    worker.postMessage({count})
    return
  }
  enableScoring()
  capture(worker,captureId)
}

function preloadModel() {
  retryModel.hidden = true
  watchModelLoad()
  if (!inPlayer(state) && hasCamera(state)) showPositionHint()
  try {
    const current = new Worker(new URL('./pose.worker.ts', import.meta.url), { type: 'module' })
    worker = current
    current.onerror = () => {
      if (worker === current) modelFailed(UI.modelFailed)
    }
    current.onmessage = ({ data }) => {
      if (worker !== current || (data.id !== undefined && data.id !== captureId)) {
        data.frame?.close()
        return
      }
      if (data.error) {
        console.error(data.error)
        return modelFailed(data.id !== undefined ? UI.modelError : UI.modelFailed)
      }
      if (data.progress !== undefined) return watchModelLoad()
      if (data.ready) {
        modelPlayers = data.ready
        clearTimeout(modelTimeout)
        return startCapture()
      }
      update(data.poses,data.time,data.frame)
      data.frame?.close()
      capture(current,data.id)
    }
    current.postMessage({count:state.players || 1, assetOrigin})
  } catch (error) {
    console.error(error)
    modelFailed(UI.modelFailed)
  }
}
retryModel.onclick = preloadModel

// Only transfer a frame when the worker is idle, so slow devices skip frames instead of accumulating lag.
function capture(current: Worker, id: number) {
  requestAnimationFrame(async timestamp => {
    if (worker !== current || captureId !== id || !hasCamera(state)) return
    if ((!inPlayer(state) || !clip.paused || !feed.hidden) && camera.readyState >= 2) {
      // A setup frame may return after playback starts. Never score it.
      const time = scoring() ? clip.currentTime : null
      try {
        const frame = await createImageBitmap(camera)
        if (worker !== current || captureId !== id || !hasCamera(state)) return frame.close()
        current.postMessage({ frame, time, timestamp, id, debug: !feed.hidden && !camera.hidden }, [frame])
      } catch {
        if (worker === current && captureId === id && hasCamera(state)) watchOnly(UI.noWebcam)
      }
    } else capture(current,id)
  })
}

function problem(message: string) {
  if (workout) {
    workout.failed.push(state.song.title)
    return advance('failed',UI.workoutFail+' · '+state.song.title)
  }
  exit('failed')
  show(UI.failedStart)
  content.textContent = message
}
async function prepareTrack(id: number) {
  try {
    const track = await loadTrack(state.song)
    if (id !== state.session) return
    dispatch({type:'track',track})
    enableScoring()
  } catch (error) {
    if (id !== state.session) return
    console.error(error)
    event(state.song,'motion_failed')
    dispatch({type:'track',track:null})
    if (state.phase === 'dance') watchOnly(UI.trackFailed)
  }
}

function renderFraming() {
  const {framing,players} = state
  if (!inPlayer(state)) {
    if (!framing.length) return
    status.replaceChildren(...framing.map((hint,i) => {
      const badge = document.createElement('span')
      badge.dataset.framing = hint
      if (players === 2) {
        const name = document.createElement('b')
        name.textContent = i === 0 ? UI.left : UI.right
        badge.append(name)
      }
      badge.append(framingText[hint])
      return badge
    }))
    return
  }
  for (const [i,meter] of Array.from(meters.children).entries()) {
    const hint = framing[i]
    const message = meter.querySelector<HTMLElement>('.position-hint')!
    if (hint) meter.setAttribute('data-framing',hint)
    else meter.removeAttribute('data-framing')
    message.textContent = hint ? framingText[hint] : ''
  }
}

function showPositionHint() {
  status.textContent = state.players === 1 ? UI.checkPose : UI.checkBoth
}

function pauseCountdown() {
  clearTimeout(timer)
  stopSample()
  stopEffects()
  dispatch({type:'pause'})
}

function tick() {
  let delay = 1000
  if (state.phase==='rest') {
    el('#rest-time').textContent = clock(state.seconds)
    if (document.hidden) return dispatch({type:'pause'})
    if (state.paused) return
    // Keep the remaining fraction of a second when the music resumes.
    delay = restEndsAt - performance.now() - (state.seconds-1)*1000
  } else if (state.phase === 'countdown') {
    if (document.hidden) return pauseCountdown()
    const digit = document.createElement('span')
    digit.textContent = String(state.seconds)
    countdown.replaceChildren(digit)
    countdownBurst(countdown)
  } else return
  timer = window.setTimeout(()=>{
    if (state.seconds === 1) return state.phase==='rest' ? nextSong() : begin()
    dispatch({type:'tick'})
    tick()
  },delay)
}

pauseStart.onclick = continueButton.onclick = togglePause
el('#start-now').onclick = begin

function startCountdown() {
  dispatch({type:'camera'})
  // Avoid concurrent hardware video decoders while drawing poses on the TV.
  if (!tvMode || !phone?.active) clip.preload(state.song)
  showPositionHint()
  tick()
}

const phoneButton = el<HTMLButtonElement>('#phone-link')
phoneButton.hidden = import.meta.env.MODE!=='phone' && location.protocol!=='https:'
phoneButton.onclick = ()=>{
  stopSample()
  if (phone) return phone.toggle()
  void loadPhone().then(({setupPhone})=>{
    if (phone || home.hidden || document.querySelector('dialog[open]')) return
    phone = setupPhone(phoneButton,{
      connected() {
        stopModel()
        retryModel.hidden = true
        if (!state.players) dispatch({type:'mode',players:1})
      },
      disconnected(active) {
        if (tvMode) {
          if (state.phase==='catalog') dispatch({type:'mode',players:0})
          else previewOnReturn = true
        }
        if (active) {
          event(state.song,'camera_lost')
          watchOnly(UI.cameraLost)
        }
      },
      frame(poses,width,height,capturedAt) {
        if (state.phase!=='permission' && !hasCamera(state)) return
        const active = scoring()
        if (active && capturedAt<Math.max(roundStartedAt,clip.playingSince)) return
        if (canvas.width!==width) canvas.width = width
        if (canvas.height!==height) canvas.height = height
        if (state.phase==='permission') startCountdown()
        const delay = Math.max(0,performance.now()-capturedAt)/1000
        const time = active ? Math.max(0,clip.currentTime-delay) : null
        update(poses,time)
      },
    })
    phone.toggle()
  }).catch(()=>{ el('#library-note').textContent = UI.phoneUnavailable })
}

async function prepareCamera(id: number, resume = false) {
  if (!resume) {
    unlockSound()
    el('#setup h2').textContent = state.players === 1 ? UI.stepIn : UI.frameBoth
    if (phone?.connected) {
      guide = new FramingGuide()
      status.textContent = UI.phoneWaiting
      phone.start(state.players)
      return
    }
    if (!worker) preloadModel()
    status.textContent = UI.permission
  }
  const attempt = captureId
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 960 }, height: { ideal: 540 } }, audio: false
    })
    if (id !== state.session || attempt !== captureId) return stream.getTracks().forEach(t => t.stop())
    camera.srcObject = stream
    stream.getVideoTracks()[0].onended = () => {
      if (camera.srcObject === stream) {
        event(state.song,'camera_lost')
        watchOnly(UI.cameraLost)
      }
    }
    await camera.play()
    if (camera.srcObject !== stream) return
    guide = new FramingGuide()
    canvas.width = camera.videoWidth
    canvas.height = camera.videoHeight
    if (resume) {
      if (!worker) return watchOnly(UI.noTracking)
      dispatch({type:'reconnect'})
      el('#track-warning').textContent = UI.scoreResumed
    } else startCountdown()
    startCapture()
  } catch (error) {
    if (id !== state.session || attempt !== captureId) return
    event(state.song,error instanceof DOMException && error.name==='NotAllowedError' ? 'camera_denied' : 'camera_failed')
    watchOnly(UI.noWebcam)
  }
}

function startSong(song: Song, preview = false) {
  dialog.close()
  phone?.cancelPairing()
  if (workout && workout.queue.length>1 && restSource) {
    restVideo.preload = 'auto'
    if (!restVideo.src || restVideo.error) restVideo.src = restSource
  }
  dispatch({type:'open',song,preview})
  el('#track-warning').textContent = ''
  if (!song.freestyle) void prepareTrack(state.session)
  if (state.phase === 'permission') {
    if (tvMode && phone?.connected) stopSample()
    else playSetupSample(song)
    void prepareCamera(state.session)
  } else openPlayer()
}
el('#again').onclick = () => selectSong(state.song)

function watchOnly(message: string) {
  const wasPlaying = inPlayer(state)
  const {round,started,interruptedAt} = state
  stopEffects()
  stopCamera()
  if (state.phase==='rest') {
    el('#track-warning').textContent = message+UI.watchOnly
    return
  }
  if (started && interruptedAt === null) event(state.song,'interrupted')
  const at = Math.floor(clip.currentTime)
  dispatch({type:'watch',time:at})
  const time = Math.floor(at/60)+':'+String(at%60).padStart(2,'0')
  const points = round?.players.map(p=>p.name+' '+p.score.points).join(' · ')
  el('#track-warning').textContent = message + (points
    ? UI.scoreStopped+time+'. '+points+UI.pts
    : UI.watchOnly)
  if (!wasPlaying) openPlayer()
}

reconnect.onclick = async () => {
  reconnect.disabled = true
  try { await prepareCamera(state.session,true) }
  finally { reconnect.disabled = false }
}

function begin() {
  if (state.phase !== 'countdown' && state.phase !== 'ready') return
  if (state.trackFailed) return watchOnly(UI.trackFailed)
  if (!worker && !phone?.active) return watchOnly(UI.noTracking)
  dispatch({type:'play'})
  openPlayer()
}

function openPlayer() {
  clearTimeout(timer)
  if (workout) {
    const current = workout
    const updateTime = () => {
      const elapsed = current.elapsed + clip.currentTime
      el('#routine-progress').textContent = UI.track+' '+current.progress+' · '+clock(elapsed)
    }
    updateTime()
    progressTimer = window.setInterval(updateTime,500)
  }
  revealTools()
  stopSample()
  stopEffects()
  el('#source').hidden = true
  el('#playfield').classList.toggle('free',!!state.song.freestyle)
  el('#bar').style.transform = 'scaleX(0)'
  void clip.open(state.song,()=>{
    dispatch({type:'started'})
    event(state.song,state.started ? 'start' : 'preview')
    enableScoring()
  })
  // The catalog or camera request may finish after visibilitychange.
  if (tvMode && document.hidden) pausePlayer()
}

function enableScoring() {
  if ((state.players === modelPlayers || phone?.active) && !state.round) dispatch({type:'score',time:clip.currentTime})
}

function renderMeters(round?: Round) {
  meters.replaceChildren()
  if (!round) return
  const count = round.players.length
  for (const {name} of round.players) {
    const meter = document.createElement(count === 1 ? 'div' : 'article')
    if (count === 1) {
      meter.className='solo-meter'
      meter.append(stars(0))
    }
    if (count === 2) {
      meter.innerHTML = `<b></b><strong>0</strong><span>${UI.go}</span><small>${UI.streak}0</small>`
      meter.querySelector('b')!.textContent = name
    }
    const hint = document.createElement('i')
    hint.className = 'position-hint'
    hint.setAttribute('role','status')
    meter.append(document.createElement('em'),hint)
    meters.append(meter)
  }
}

function pausePlayer() {
  dispatch({type:'pause'})
  clip.pause()
}

function togglePause() {
  if (state.phase==='rest') {
    clearTimeout(timer)
    dispatch({type:state.paused ? 'resume' : 'pause'})
    return tick()
  }
  if (state.phase === 'countdown') return pauseCountdown()
  if (state.phase === 'ready') {
    dispatch({type:'resume'})
    if (!tvMode || !phone?.active) playSetupSample(state.song)
    return tick()
  }
  if (!inPlayer(state)) return
  if (state.paused) {
    dispatch({type:'resume'})
    clip.play()
  } else if (!clip.paused) pausePlayer()
  else if (tvMode) clip.play()
}
el('#pause').onclick = el('#resume').onclick = togglePause
setupRemote(togglePause,leave)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    if (state.phase === 'permission' && (!tvMode || !phone?.active)) playSetupSample(state.song)
    return
  }
  stopSample()
  if (state.phase === 'countdown') return pauseCountdown()
  if (state.paused) return
  if (state.phase === 'rest') {
    clearTimeout(timer)
    dispatch({type:'pause'})
  } else if (inPlayer(state) && (tvMode || !clip.paused)) pausePlayer()
})
window.addEventListener('keydown', e => {
  if (e.defaultPrevented || document.querySelector('dialog[open]') || e.target instanceof HTMLSelectElement) return
  if (e.code === 'KeyD' && !e.repeat && !e.metaKey && !e.ctrlKey) {
    if (state.phase !== 'catalog') debugMode.click()
  }
  if (e.key === 'Escape' && !e.repeat && state.phase !== 'catalog') {
    if (stage.classList.contains('expanded')) void toggleFullscreen()
    else leave()
  }
  if (e.code === 'Space' && state.phase !== 'catalog' && !setupActions.contains(e.target as Node) && !join.contains(e.target as Node)) {
    e.preventDefault()
    if (!e.repeat) togglePause()
  }
})
