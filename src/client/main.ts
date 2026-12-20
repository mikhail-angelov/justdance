import type { Song, Pose } from '../types'
import '@fontsource/anton/latin-400.css'
import '@fontsource-variable/golos-text'
import './style.css'
import { createIcons, Music2, Plus, LockKeyhole, ScanLine, PersonStanding, Video, Trophy, CircleHelp, MessageCircle, Maximize, Volume2, VolumeX, UserRound, UsersRound, Play, CirclePlay, Pause, X } from 'lucide'
import { playback } from './playback'
import { catalog, renderCatalog, stopSample } from './catalog'
import { assetOrigin, songs, loadTrack, event, read, post } from './library'
import { unlockSound, celebrate, countdownBurst, stopEffects } from './effects'
import './admin'
import { drawCamera, drawSkeletons } from './poses'
import { FramingGuide, framingText } from './framing'
import { coachesAt } from './scoring'
import type { Round, Result } from './round'
import { reduce, initialSession, hasCamera, inPlayer, type Action, type State, type Players } from './state'
import videoCache from './video-cache?worker&url'

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register(videoCache).catch(error=>console.warn('Недоступен кеш видео',error))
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
const pauseStart = el<HTMLButtonElement>('#pause-start')
const continueButton = el<HTMLButtonElement>('#continue')
const reference = el<HTMLCanvasElement>('#reference')
let referenceFrame = 0
const status = el('#status'), meters = el('#meters'), countdown = el('#countdown')
const pause = el('#break')
const retryModel = el<HTMLButtonElement>('#retry-model')
const reconnect = el<HTMLButtonElement>('#reconnect')
let worker: Worker | undefined
let modelPlayers = 0
let modelTimeout = 0
let timer = 0
let captureId = 0
let guide = new FramingGuide()

let state: State = {
  ...initialSession, phase:'catalog', session:0, song:songs[0],
  players:read<number>('move.players',1) === 2 ? 2 : 1,
  debug:false, camera:read('move.debug-camera',true), reference:read('move.debug-reference',true),
}

function dispatch(action: Action) {
  const previous = state
  state = reduce(state,action)
  if (state === previous) return
  if (state.round !== previous.round) renderMeters(state.round)
  if (action.type === 'framing') return renderFraming()
  if (action.type !== 'tick') renderState()
}

function renderState() {
  const { phase, players, paused, interruptedAt } = state
  el('#solo').ariaPressed = String(players === 1)
  el('#duo').ariaPressed = String(players === 2)
  el('#preview').ariaPressed = String(players === 0)
  home.hidden = phase !== 'catalog'
  stage.hidden = !inPlayer(state)
  setup.hidden = inPlayer(state) || phase === 'catalog'
  setupActions.hidden = phase !== 'ready' && phase !== 'countdown'
  countdown.hidden = pauseStart.hidden = phase !== 'countdown'
  continueButton.hidden = phase !== 'ready'
  pause.hidden = !paused
  el('#pause').hidden = phase !== 'dance' && interruptedAt === null
  el('#bar').hidden = meters.hidden = phase !== 'dance'
  reconnect.hidden = phase !== 'preview' || interruptedAt === null || state.trackFailed || !worker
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
function selectSong(song: Song) {
  history.pushState({fromMenu:true, count:state.players},'','#track/'+encodeURIComponent(song.id))
  startSong(song)
}

function openLocation() {
  if (state.phase !== 'catalog') resetGame()
  if (!location.hash.startsWith('#track/')) return
  const song = songs.find(s=>'#track/'+encodeURIComponent(s.id)===location.hash)
  if (!song) {
    history.replaceState(null,'',location.pathname+location.search)
    el('#library-note').textContent = 'Этого трека нет в каталоге.'
    return
  }
  // Shared links open in preview without asking the visitor for camera access.
  if (history.state?.fromMenu) mode(history.state.count)
  startSong(song,!history.state?.fromMenu)
}

catalog(selectSong).then(()=>{
  window.addEventListener('popstate',openLocation)
  openLocation()
})
createIcons({ icons: { Music2, Plus, LockKeyhole, ScanLine, PersonStanding, Video, Trophy, CircleHelp, MessageCircle, Maximize, Volume2, VolumeX, UserRound, UsersRound, Play, CirclePlay, Pause, X } })
document.querySelectorAll<HTMLButtonElement>('.full').forEach(button => {
  button.onclick = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()
})

el('#again').after(el('header .sponsor').cloneNode(true))
function show(title: string, results = false) {
  stopSample()
  el('#modal h2').textContent = title
  content.replaceChildren()
  el('#again').hidden = !results
  dialog.showModal()
}
el('#help').onclick = () => {
  show('Как играть')
  content.append(el<HTMLTemplateElement>('#instructions').content.cloneNode(true))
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
  submit.textContent = 'Отправляем…'
  try {
    await post('support',Object.fromEntries(new FormData(supportForm)))
    supportForm.reset()
    supportForm.hidden = true
    sent.hidden = false
    support.querySelector('button')!.focus()
  } catch (error) {
    output.textContent = error instanceof TypeError ? 'Нет связи с сервером. Попробуй ещё раз.' : (error as Error).message
  } finally {
    supportForm.inert = false
    submit.textContent = 'Отправить'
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
  meter.setAttribute('aria-label', Math.min(5, Math.floor(value)) + ' из 5 звёзд')
}

function records(song: Song): Result[] {
  return read<Result[]>(duoKey(song),[])
}
function list(rows: Result[]) {
  rows.forEach(({ name, points, best }, index) => {
    const row = document.createElement('div')
    row.className = 'row'
    const label = document.createElement('b')
    label.textContent = (index + 1) + '. ' + name
    const total = document.createElement('strong')
    total.textContent = points.toLocaleString('ru') + ' очк.'
    const combo = document.createElement('span')
    combo.textContent = 'Лучшая серия ×' + best
    row.append(label, total, combo)
    content.append(row)
  })
}
el('#ranking').onclick = () => {
  show('Рекорды')
  const top = songs.flatMap(song => {
    const solo = read<number|null>(soloKey(song),null)
    const duo = records(song)[0]
    if (solo === null && !duo) return []
    const duoStars = duo?.rating ?? 0
    return [{song, solo, duo, score:Math.max(solo ?? 0,duoStars)}]
  }).sort((a,b)=>b.score-a.score || a.song.title.localeCompare(b.song.title,'ru')).slice(0,10)
  if (!top.length) {
    content.textContent = 'Станцуй первую песню, чтобы установить рекорд!'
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
      solo !== null ? 'Соло '+solo+' из 5' : '',
      duo ? 'Дуэт '+duo.points.toLocaleString('ru')+' очк.' : '',
    ].filter(Boolean).join(' · ')
    row.append(title,stars(score),details)
    ranking.append(row)
  }
  content.append(ranking)
}
function finish() {
  const {song:selected, round, track, interruptedAt} = state
  const game = state.phase === 'dance'
  const result = round?.finish(track,clip.duration,game,interruptedAt !== null)
  exit(result?.results.length && !result.partial ? 'finish' : 'untracked')
  if (!result && !game) return
  if (!result?.results.length) {
    show(result ? 'Камера не увидела игроков' : 'Не удалось начать подсчёт',true)
    content.textContent = 'Рекорд не записан. Проверь, что плечи и руки видны в кадре.'
    return
  }
  const {results,partial,duo} = result
  const incompleteDuo = duo && results.length===1
  if (partial || incompleteDuo) {
    show('Личный результат',true)
    list(results)
    content.append(partial ? 'Подсчёт шёл только часть песни. Результат вне рейтинга.' :
      'Второго игрока не было видно. Результат вне рейтинга дуэтов.')
    return
  }
  if (!duo) {
    const earned = results[0].rating
    show('Твой результат', true)
    content.append(stars(earned))
    try { localStorage.setItem(soloKey(selected), String(Math.max(earned,read(soloKey(selected),0)))) }
    catch { content.append('Браузер не разрешил сохранить рекорд.') }
    return
  }
  show(results[0].points === results[1].points ? 'Ничья!' : 'Результаты', true)
  list(results)
  try {
    const best = [...records(selected), ...results].sort((a,b)=>b.rating-a.rating || b.points-a.points)
    localStorage.setItem(duoKey(selected), JSON.stringify(best.slice(0,10)))
  } catch { content.append('Браузер не разрешил сохранить рекорд.') }
}

function stopCamera() {
  captureId++
  const stream = camera.srcObject as MediaStream | null
  stream?.getTracks().forEach(t => t.stop())
  camera.srcObject = null
  drawCamera(canvas, [])
  drawCamera(feed, [])
}
function resetGame(reason: 'exit'|'pagehide'|'finish'|'untracked'|'failed' = 'exit') {
  if (state.phase === 'catalog') return
  if (reason === 'failed' || (state.started && state.interruptedAt === null)) event(state.song,reason)
  clearTimeout(timer)
  stopEffects()
  clip.close()
  stopCamera()
  dispatch({type:'close'})
  renderCatalog()
}
function exit(reason?: 'finish'|'untracked'|'failed') {
  resetGame(reason)
  if (history.state?.fromMenu) history.back()
  else history.replaceState(null,'',location.pathname+location.search)
}
document.querySelectorAll<HTMLButtonElement>('.exit').forEach(b => b.onclick = () => exit())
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
  showCamera.hidden = phase === 'preview'
  debugOptions.hidden = !debug || (showCamera.hidden && showReference.hidden)
  camera.hidden = debug && !state.camera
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
      } else if (bodies[i] && score.accuracy===0) meter.querySelector('em')!.textContent = 'Двигайся!'
      if (count === 1) {
        fillStars(meter.querySelector<HTMLElement>('.stars')!, active.rating(score.points,clip.duration))
        return
      }
      meter.querySelector('strong')!.textContent = score.points.toLocaleString('ru')
      meter.querySelector('span')!.textContent = score.feedback ? score.feedback+' '+score.accuracy+'%' : '—'
      meter.querySelector('small')!.textContent = 'Серия ×' + score.combo
    })
    if (hits.length) celebrate(hits,strong,star)
  }
}

function modelFailed(message: string) {
  clearTimeout(modelTimeout)
  worker?.terminate()
  worker = undefined
  modelPlayers = 0
  retryModel.hidden = false
  if (!inPlayer(state)) status.textContent = message
  if (state.phase === 'dance') watchOnly(message)
  else renderState()
}

function watchModelLoad() {
  clearTimeout(modelTimeout)
  modelTimeout = window.setTimeout(()=>modelFailed('Загрузка остановилась'),45000)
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
      if (worker === current) modelFailed('Не удалось запустить распознавание')
    }
    current.onmessage = ({ data }) => {
      if (worker !== current || (data.id !== undefined && data.id !== captureId)) {
        data.frame?.close()
        return
      }
      if (data.error) {
        console.error(data.error)
        return modelFailed(data.id !== undefined ? 'Ошибка распознавания движений' : 'Не удалось запустить распознавание')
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
    modelFailed('Не удалось запустить распознавание')
  }
}
retryModel.onclick = preloadModel
preloadModel()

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
        if (worker === current && captureId === id && hasCamera(state)) watchOnly('Камера недоступна')
      }
    } else capture(current,id)
  })
}

function problem(message: string) {
  exit('failed')
  show('Не удалось начать')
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
    dispatch({type:'track',track:null})
    if (state.phase === 'dance') watchOnly('Движения не загрузились')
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
        name.textContent = i === 0 ? 'Левый' : 'Правый'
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
  status.textContent = state.players === 1 ? 'Проверь, что видны плечи и руки' : 'Встаньте каждый на своей половине экрана'
}

function pauseCountdown() {
  clearTimeout(timer)
  stopEffects()
  dispatch({type:'pause'})
}

function tick() {
  if (state.phase !== 'countdown') return
  if (document.hidden) return pauseCountdown()
  const digit = document.createElement('span')
  digit.textContent = String(state.seconds)
  countdown.replaceChildren(digit)
  countdownBurst(countdown)
  timer = window.setTimeout(()=>{
    if (state.seconds === 1) return begin()
    dispatch({type:'tick'})
    tick()
  },1000)
}

pauseStart.onclick = continueButton.onclick = togglePause
el('#start-now').onclick = begin

async function prepareCamera(id: number, resume = false) {
  if (!resume) {
    if (!worker) preloadModel()
    unlockSound()
    el('#setup h2').textContent = state.players === 1 ? 'Встань в кадр' : 'Встаньте в кадр'
    status.textContent = 'Разреши доступ к камере в браузере'
  }
  const attempt = captureId
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 960 }, height: { ideal: 540 } }, audio: false
    })
    if (id !== state.session || attempt !== captureId) return stream.getTracks().forEach(t => t.stop())
    camera.srcObject = stream
    stream.getVideoTracks()[0].onended = () => {
      if (camera.srcObject === stream) watchOnly('Камера отключилась')
    }
    await camera.play()
    if (camera.srcObject !== stream) return
    guide = new FramingGuide()
    canvas.width = camera.videoWidth
    canvas.height = camera.videoHeight
    if (resume) {
      if (!worker) return watchOnly('Распознавание недоступно')
      dispatch({type:'reconnect'})
      el('#track-warning').textContent = 'Подсчёт возобновлён. Результат вне рейтинга.'
    } else {
      dispatch({type:'camera'})
      clip.preload(state.song)
      showPositionHint()
      tick()
    }
    startCapture()
  } catch {
    if (id === state.session && attempt === captureId) watchOnly('Камера недоступна')
  }
}

function startSong(song: Song, preview = false) {
  dialog.close()
  stopSample()
  dispatch({type:'open',song,preview})
  el('#track-warning').textContent = ''
  if (!song.freestyle) void prepareTrack(state.session)
  if (state.phase === 'permission') void prepareCamera(state.session)
  else openPlayer()
}
el('#again').onclick = () => selectSong(state.song)

function watchOnly(message: string) {
  const wasPlaying = inPlayer(state)
  const {round,started,interruptedAt} = state
  stopEffects()
  stopCamera()
  if (started && interruptedAt === null) event(state.song,'interrupted')
  const at = Math.floor(clip.currentTime)
  dispatch({type:'watch',time:at})
  const time = Math.floor(at/60)+':'+String(at%60).padStart(2,'0')
  const points = round?.players.map(p=>p.name+' '+p.score.points).join(' · ')
  el('#track-warning').textContent = message + (points
    ? '. Подсчёт остановлен на '+time+'. '+points+' очк.'
    : '. Просмотр без очков.')
  if (!wasPlaying) openPlayer()
}

reconnect.onclick = async () => {
  reconnect.disabled = true
  try { await prepareCamera(state.session,true) }
  finally { reconnect.disabled = false }
}

function begin() {
  if (state.phase !== 'countdown' && state.phase !== 'ready') return
  if (state.trackFailed) return watchOnly('Движения не загрузились')
  if (!worker) return watchOnly('Распознавание недоступно')
  dispatch({type:'play'})
  openPlayer()
}

function openPlayer() {
  clearTimeout(timer)
  stopEffects()
  el('#source').hidden = true
  el('#playfield').classList.toggle('free',!!state.song.freestyle)
  el('#bar').style.transform = 'scaleX(0)'
  void clip.open(state.song,()=>{
    dispatch({type:'started'})
    event(state.song,state.started ? 'start' : 'preview')
    enableScoring()
  })
}

function enableScoring() {
  if (state.players === modelPlayers && !state.round) dispatch({type:'score',time:clip.currentTime})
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
      meter.innerHTML = '<b></b><strong>0</strong><span>Вперёд!</span><small>Серия ×0</small>'
      meter.querySelector('b')!.textContent = name
    }
    const hint = document.createElement('i')
    hint.className = 'position-hint'
    hint.setAttribute('role','status')
    meter.append(document.createElement('em'),hint)
    meters.append(meter)
  }
}

function togglePause() {
  if (state.phase === 'countdown') return pauseCountdown()
  if (state.phase === 'ready') {
    dispatch({type:'resume'})
    return tick()
  }
  if (!inPlayer(state)) return
  if (state.paused) {
    dispatch({type:'resume'})
    clip.play()
  } else if (!clip.paused) {
    dispatch({type:'pause'})
    clip.pause()
  }
}
el('#pause').onclick = el('#resume').onclick = togglePause
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return
  stopSample()
  if (state.phase === 'countdown' || (inPlayer(state) && !state.paused)) togglePause()
})
window.addEventListener('keydown', e => {
  if (document.querySelector('dialog[open]')) return
  if (e.code === 'KeyD' && !e.repeat && !e.metaKey && !e.ctrlKey) {
    if (state.phase !== 'catalog') debugMode.click()
  }
  if (e.key === 'Escape' && state.phase !== 'catalog') exit()
  if (e.code === 'Space' && state.phase !== 'catalog' && !setupActions.contains(e.target as Node)) {
    e.preventDefault()
    if (!e.repeat) togglePause()
  }
})
