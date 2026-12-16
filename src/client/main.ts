import type { Song, Pose, Track } from '../types'
import '@fontsource/anton/latin-400.css'
import '@fontsource-variable/golos-text'
import './style.css'
import { createIcons, Music2, LockKeyhole, ScanLine, Trophy, CircleHelp, MessageCircle, Maximize, Volume2, VolumeX, UserRound, UsersRound, Play, CirclePlay, Pause, X } from 'lucide'
import { playback } from './playback'
import { catalog, renderCatalog, stopSample } from './catalog'
import { assetOrigin, songs, loadTrack, event, read, post } from './library'
import { unlockSound, celebrate, stopEffects } from './effects'
import './admin'
import { drawCamera, drawSkeletons } from './poses'
import { coachesAt, Score } from './scoring'
import videoCache from './video-cache?worker&url'

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register(videoCache).catch(error=>console.warn('Недоступен кеш видео',error))
}

const el = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const home = el('#home'), setup = el('#setup'), stage = el('#stage')
const clip = playback(finish, problem)
const camera = el<HTMLVideoElement>('#camera')
const dialog = el<HTMLDialogElement>('#modal'), content = el('#content')
const canvas = el<HTMLCanvasElement>('#monitor canvas'), feed = el<HTMLCanvasElement>('#feed')
const debugMode = el<HTMLInputElement>('#debug-mode')
const debugButton = el<HTMLButtonElement>('#debug')
const debugOptions = el('#debug-options')
const showCamera = el<HTMLButtonElement>('#debug-camera')
const showReference = el<HTMLButtonElement>('#debug-reference')
const continueButton = el<HTMLButtonElement>('#continue')
const reference = el<HTMLCanvasElement>('#reference')
let referenceFrame = 0
let selected = songs[0]
let readySince = 0
const status = el('#status'), meters = el('#meters'), countdown = el('#countdown')
const pause = el('#break')
let count = 1
const detector = el('#detector')
const progress = el<HTMLProgressElement>('#model-progress')
const modelLabel = detector.querySelector('label')!
const percentage = detector.querySelector('strong')!
const retryModel = el<HTMLButtonElement>('#retry-model')
const retryTrack = el<HTMLButtonElement>('#retry-track')
let worker: Worker | undefined
let modelPlayers = 0
let cameraReady = false
let modelTimeout = 0
let track: Track | null = null
let players: {name: string, score: Score, meter: HTMLElement}[] = []
let timer = 0
let generation = 0

function mode(n: number) {
  count = n
  el('#solo').setAttribute('aria-pressed', String(n === 1))
  el('#duo').setAttribute('aria-pressed', String(n === 2))
  el('#preview').setAttribute('aria-pressed', String(n === 0))
  if (debugMode.checked) syncDebug()
  if (n) {
    try { localStorage.setItem('move.players', String(n)) } catch {}
  }
}
try { count = localStorage.getItem('move.players') === '2' ? 2 : 1 } catch {}
mode(count)
el('#solo').onclick = () => mode(1)
el('#duo').onclick = () => mode(2)
el('#preview').onclick = () => mode(0)
catalog(selectSong)
createIcons({ icons: { Music2, LockKeyhole, ScanLine, Trophy, CircleHelp, MessageCircle, Maximize, Volume2, VolumeX, UserRound, UsersRound, Play, CirclePlay, Pause, X } })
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

type RecordEntry = { name: string, points: number, best: number }
function duoKey(song: Song) { return 'move.' + song.id + '.duo' }
function soloKey(song: Song) { return 'move.' + song.id + '.stars' }
function soloBest(song: Song) {
  try { return Number(localStorage.getItem(soloKey(song))) } catch { return 0 }
}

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

function soloStars(points: number) {
  const maxPoints = Math.max(1,Math.round((track ? track.frames.length / track.fps : clip.duration) * 2)) * 100
  return Math.min(5, points / (maxPoints * .15))
}

function records(song: Song): RecordEntry[] {
  try { return JSON.parse(localStorage.getItem(duoKey(song)) || '[]') } catch { return [] }
}
function list(rows: RecordEntry[]) {
  if (!rows.length) {
    const empty = document.createElement('p')
    empty.textContent = 'Пока нет результатов в дуэте'
    content.append(empty)
  }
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
  const select = document.createElement('select')
  select.setAttribute('aria-label', 'Трек')
  for (const song of songs) select.add(new Option(song.title, song.id))
  select.value = selected.id
  function updateRecords() {
    const song = songs[select.selectedIndex]
    content.replaceChildren(select, 'Соло · лучший результат', stars(soloBest(song)), 'Дуэт')
    list(records(song))
  }
  updateRecords()
  select.onchange = updateRecords
}
function finish() {
  if (players.length) event(selected,'finish')
  for (const {score} of players) score.update(track, clip.duration)
  const results = players.map(({ name, score }) => ({ name, points: score.points, best: score.best }))
    .sort((a,b) => b.points - a.points)
  exit()
  if (!results.length) return
  if (results.length === 1) {
    const earned = Math.floor(soloStars(results[0].points))
    show('Твой результат', true)
    content.append(stars(earned))
    try { localStorage.setItem(soloKey(selected), String(Math.max(earned, soloBest(selected)))) } catch {}
    return
  }
  show(results[0].points === results[1]?.points ? 'Ничья!' : 'Результаты', true)
  list(results)
  try {
    localStorage.setItem(duoKey(selected), JSON.stringify([...records(selected), ...results].sort((a,b) => b.points - a.points).slice(0,10)))
  } catch { content.append('Браузер не разрешил сохранить рекорд.') }
}

function stopCamera() {
  generation++
  cameraReady = false
  const stream = camera.srcObject as MediaStream | null
  stream?.getTracks().forEach(t => t.stop())
  camera.srcObject = null
  drawCamera(canvas, [])
  drawCamera(feed, [])
  reference.hidden = feed.hidden = true
  cancelAnimationFrame(referenceFrame)
}
function exit() {
  clearInterval(timer)
  stopEffects()
  clip.close()
  stopCamera()
  players = []
  stage.hidden = setup.hidden = true
  home.hidden = false
  el('.filters').append(detector)
  syncDebug()
  renderCatalog()
}
document.querySelectorAll<HTMLButtonElement>('.exit').forEach(b => b.onclick = exit)
window.addEventListener('pagehide', exit)

function drawReference(previous = -1) {
  if (!track) return
  const time = clip.currentTime
  const index = Math.min(track.frames.length - 1, Math.round(time * track.fps))
  if (previous !== index) {
    drawSkeletons(reference, coachesAt(track, index))
  }
  referenceFrame = requestAnimationFrame(() => drawReference(index))
}

function syncDebug() {
  const anchor = !stage.hidden ? debugButton : !setup.hidden ? el('.setup-debug') : el('#level')
  if (anchor.nextElementSibling !== debugOptions) anchor.after(debugOptions)
  showReference.hidden = home.hidden && !!selected.freestyle
  showCamera.hidden = !stage.hidden ? !players.length : !home.hidden && !count
  debugOptions.hidden = !debugMode.checked || (showCamera.hidden && showReference.hidden)
  camera.hidden = debugMode.checked && showCamera.ariaPressed !== 'true'
  reference.hidden = !debugMode.checked || stage.hidden || !track || showReference.ariaPressed !== 'true'
  feed.hidden = !debugMode.checked || stage.hidden || !players.length
  for (const button of [debugButton, el('#menu-debug')]) {
    button.setAttribute('aria-pressed', String(debugMode.checked))
  }
  if (feed.hidden) drawCamera(feed, [])
  else {
    const size = camera.hidden ? reference : canvas
    if (feed.width !== size.width || feed.height !== size.height) {
      feed.width = size.width
      feed.height = size.height
    }
  }
  cancelAnimationFrame(referenceFrame)
  if (!reference.hidden && !debugButton.disabled && track) drawReference()
}
for (const button of [showCamera,showReference]) {
  const key = 'move.' + button.id
  button.ariaPressed = String(read(key,true))
  button.onclick = () => {
    button.ariaPressed = String(button.ariaPressed !== 'true')
    try { localStorage.setItem(key,button.ariaPressed) } catch {}
    syncDebug()
  }
}
debugMode.onchange = syncDebug
debugButton.onclick = el('#menu-debug').onclick = () => {
  debugMode.checked = !debugMode.checked
  syncDebug()
}

function update(poses: Pose[], time: number, frame?: ImageBitmap) {
  const { width, height } = canvas
  const bodies = Array.from({length: count}, (_,i) => poses.find(p => {
    const center = (p[0][0] + p[1][0]) / 2
    return count === 1 || (center < width / 2 ? 0 : 1) === i
  }))
  if (!feed.hidden) {
    if (camera.hidden) drawSkeletons(feed, bodies, height)
    else if (frame) drawCamera(feed, bodies, frame)
  }
  if (!setup.hidden) {
    drawCamera(canvas, bodies)
    const ready = !document.hidden && bodies.every(p => p && p[0][2] >= .4 && p[1][2] >= .4)
    if (!ready) readySince = 0
    else if (!readySince) readySince = performance.now()
    else if (performance.now() - readySince >= 700) return begin(true)
    status.textContent = ready ? 'Все в кадре! Начинаем…' : count === 1
      ? 'Достаточно, чтобы были видны плечи и руки'
      : 'Покажите плечи и руки, каждый на своей половине'
  } else if (!clip.paused && pause.hidden && countdown.hidden) {
    players.forEach(({ score, meter }, i) => {
      score.update(track, time, bodies[i])
      if (score.earned) {
        const reward = meter.querySelector('em')!
        reward.textContent = (score.accuracy >= 66 ? score.feedback+' ' : '') + '+' + score.earned
        if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
          reward.animate([{transform:'scale(1.13)'},{transform:'scale(1)'}],{duration:280})
        }
        if (score.accuracy >= 66) celebrate(score.accuracy >= 85)
      } else if (!bodies[i]) meter.querySelector('em')!.textContent = 'В кадр!'
      else if (score.accuracy===0) meter.querySelector('em')!.textContent = 'Двигайся!'
      if (count === 1) {
        fillStars(meter.querySelector<HTMLElement>('.stars')!, soloStars(score.points))
        return
      }
      meter.querySelector('strong')!.textContent = score.points.toLocaleString('ru')
      meter.querySelector('span')!.textContent = score.feedback + ' ' + score.accuracy + '%'
      meter.querySelector('small')!.textContent = 'Серия ×' + score.combo
    })
  }
}

function modelFailed(message: string) {
  clearTimeout(modelTimeout)
  worker?.terminate()
  worker = undefined
  modelPlayers = 0
  readySince = 0
  continueButton.disabled = true
  modelLabel.textContent = message
  retryModel.hidden = false
  progress.hidden = percentage.hidden = true
  if (!setup.hidden && cameraReady) status.textContent = 'Повтори загрузку или выбери «Просмотр» в меню.'
  if (players.length) problem(message)
}

function modelProgress(value: number) {
  clearTimeout(modelTimeout)
  progress.hidden = percentage.hidden = false
  retryModel.hidden = true
  progress.value = value
  percentage.textContent = value+'%'
  modelLabel.textContent = value === 100 ? 'Модель готова' :
    value >= 95 ? 'Запуск модели' : 'Загрузка модели'
  if (value < 100) {
    modelTimeout = window.setTimeout(()=>modelFailed('Загрузка остановилась'),45000)
  }
}

function startCapture() {
  if (!worker || !cameraReady || !modelPlayers || setup.hidden) return
  if (modelPlayers !== count) {
    modelPlayers = 0
    modelProgress(95)
    worker.postMessage({count})
    return
  }
  status.textContent = 'Проверяем положение в кадре…'
  capture(worker,generation)
}

function preloadModel() {
  modelProgress(0)
  if (!setup.hidden && cameraReady) status.textContent = 'Подготовка распознавания…'
  try {
    const current = new Worker(new URL('./pose.worker.ts', import.meta.url), { type: 'module' })
    worker = current
    current.onerror = () => {
      if (worker === current) modelFailed('Не удалось запустить распознавание')
    }
    current.onmessage = ({ data }) => {
      if (worker !== current || (data.id !== undefined && data.id !== generation)) {
        data.frame?.close()
        return
      }
      if (data.error) {
        console.error(data.error)
        return modelFailed(data.id !== undefined ? 'Ошибка распознавания движений' :
          progress.value >= 95 ? 'Не удалось запустить модель' : 'Не удалось загрузить модель')
      }
      if (data.progress !== undefined) return modelProgress(data.progress)
      if (data.ready) {
        modelPlayers = data.ready
        modelProgress(100)
        return startCapture()
      }
      if (!setup.hidden) continueButton.disabled = false
      update(data.poses,data.time,data.frame)
      data.frame?.close()
      capture(current,data.id)
    }
    current.postMessage({count:count || 1, assetOrigin})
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
    if (worker !== current || generation !== id) return
    if ((!setup.hidden || !clip.paused || !feed.hidden) && camera.readyState >= 2) {
      const time = clip.currentTime
      try {
        const frame = await createImageBitmap(camera)
        if (worker !== current || generation !== id) return frame.close()
        current.postMessage({ frame, time, timestamp, id, debug: !feed.hidden && !camera.hidden }, [frame])
      } catch {
        if (worker === current && generation === id) problem('Камера недоступна. Проверь подключение.')
      }
    } else capture(current,id)
  })
}

function problem(message: string) {
  exit()
  show('Не удалось начать')
  content.textContent = message
}
async function prepareTrack(id: number) {
  retryTrack.hidden = true
  status.textContent = 'Загружаем движения трека…'
  try {
    const data = await loadTrack(selected)
    if (id !== generation) return
    track = data
    cameraReady = true
    status.textContent = worker ? 'Подготовка распознавания…' : 'Повтори загрузку модели.'
    startCapture()
  } catch (error) {
    if (id !== generation) return
    console.error(error)
    status.textContent = 'Не удалось загрузить движения для этого трека.'
    retryTrack.hidden = false
  }
}
retryTrack.onclick = () => prepareTrack(generation)

async function prepare() {
  dialog.close()
  home.hidden = true
  setup.hidden = false
  status.after(detector)
  if (!worker) preloadModel()
  syncDebug()
  retryTrack.hidden = true
  continueButton.disabled = true
  unlockSound()
  readySince = 0
  el('#setup h2').textContent = count === 1 ? 'Встань в кадр' : 'Встаньте в кадр'
  status.textContent = 'Разреши доступ к камере в браузере'
  const id = ++generation
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 960 }, height: { ideal: 540 } }, audio: false
    })
    if (id !== generation) return stream.getTracks().forEach(t => t.stop())
    camera.srcObject = stream
    stream.getVideoTracks()[0].onended = () => {
      if (id === generation) problem('Камера отключилась. Проверь подключение и повтори попытку.')
    }
    await camera.play()
    if (id !== generation) return
    canvas.width = camera.videoWidth
    canvas.height = camera.videoHeight
    await prepareTrack(id)
  } catch (error) {
    if (id !== generation) return
    console.error(error)
    problem(camera.srcObject ? 'Проверь подключение камеры.' :
      'Разреши браузеру использовать камеру и закрой другие приложения, которые её занимают. Без камеры доступен «Просмотр».')
  }
}
el('#again').onclick = prepare

async function selectSong(song: Song) {
  selected = song
  track = null
  if (count) return prepare()
  const id = ++generation
  begin(false)
  try {
    const data = await loadTrack(song)
    if (id !== generation) return
    track = data
    debugButton.disabled = false
    syncDebug()
  } catch {
    if (id === generation) el('#track-warning').textContent = 'Движения не загрузились. Просмотр доступен без эталона.'
  }
}

function play() {
  pause.hidden = countdown.hidden = true
  event(selected,players.length ? 'start':'preview')
  clip.open(selected, players.length > 0)
}
function begin(scored: boolean) {
  home.hidden = setup.hidden = true
  stage.hidden = false
  pause.hidden = true
  debugButton.disabled = false
  el('#source').hidden = true
  el('#track-warning').textContent = ''
  el('#pause').hidden = !scored
  countdown.hidden = !scored
  meters.replaceChildren()
  el('#bar').hidden = !scored
  el('#playfield').classList.toggle('free',!!selected.freestyle)
  el('#bar').style.transform = 'scaleX(0)'
  if (!scored) {
    debugButton.disabled = true
    syncDebug()
    return play()
  }
  players = (count === 1 ? ['Игрок'] : ['Левый', 'Правый']).map(name => {
    const meter = document.createElement(count === 1 ? 'div' : 'article')
    if (count === 1) {
      meter.className='solo-meter'
      meter.append(stars(0))
    }
    if (count === 2) {
      meter.innerHTML = '<b></b><strong>0</strong><span>Вперёд!</span><small>Серия ×0</small>'
      meter.querySelector('b')!.textContent = name
    }
    meter.append(document.createElement('em'))
    meters.append(meter)
    return { name, score: new Score(), meter }
  })
  syncDebug()
  let seconds = 3
  countdown.hidden = false
  countdown.textContent = String(seconds)
  timer = window.setInterval(() => {
    countdown.textContent = String(--seconds)
    if (!seconds) {
      clearInterval(timer)
      play()
    }
  }, 1000)
}
continueButton.onclick = () => {
  if (!setup.hidden) begin(true)
}
function togglePause() {
  if (stage.hidden || !countdown.hidden) return
  if (pause.hidden && !clip.paused) {
    clip.pause()
    pause.hidden = false
  } else {
    pause.hidden = true
    if (el('#source').hidden) play()
    else clip.play()
  }
}
el('#pause').onclick = el('#resume').onclick = togglePause
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopSample()
  if (!document.hidden || stage.hidden) return
  if (!countdown.hidden) {
    clearInterval(timer)
    countdown.hidden = true
    pause.hidden = false
  } else if (!clip.paused) togglePause()
})
window.addEventListener('keydown', e => {
  if (document.querySelector('dialog[open]')) return
  if (e.code === 'KeyD' && !e.repeat && !e.metaKey && !e.ctrlKey) {
    el('#menu-debug').click()
  }
  if (e.key === 'Escape' && home.hidden) exit()
  if (e.code === 'Space' && !stage.hidden) {
    e.preventDefault()
    if (!e.repeat) togglePause()
  }
})
