import type { Song } from '../types'
import { suggestTitle, songs, refresh, lastPlay, popularity, addSong, removeSong, useServerCatalog } from './library'
import { createIcons, Play, Trash2, Dumbbell, Shuffle, Share2 } from 'lucide'
import { clock, plan, Workout } from './fitness'
import { songCover, visibleCovers } from './covers'
import { scoreBadge, restoreBadges } from './hall'
import { event, shareLink } from './metrics'
import { focusCatalog, tvMode } from './remote'
const sound = document.querySelector<HTMLButtonElement>('#sound')!
const previews = new Map<string, HTMLVideoElement>()
let active: HTMLVideoElement | undefined
let preparing = false
let hoverTimer = 0
let muted = false
let blocked = false

function updateSound() {
  const audible = !muted && !blocked
  sound.setAttribute('aria-checked', String(audible))
  sound.querySelector('span')!.textContent = blocked ? UI.enableSound : UI.sound
  sound.title = audible ? UI.hover : UI.enableHover
  if (active) active.muted = !audible
}
sound.onclick = () => {
  muted = !muted && !blocked
  blocked = false
  updateSound()
}

// Autoplay can be blocked before the first user gesture. Keep that separate
// from an explicit mute, which should survive clicks elsewhere in the catalog.
function restorePreviewSound(event: Event) {
  if (!event.isTrusted || !blocked || muted || sound.contains(event.target as Node)) return
  if (event instanceof KeyboardEvent && (event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.key === 'Escape')) return
  blocked = false
  updateSound()
  if (active) void playSample(active)
}

export function stopSample() {
  clearTimeout(hoverTimer)
  preparing = false
  if (!active) return
  const video = active
  active = undefined
  video.closest('.tile')?.querySelector('.listen')?.setAttribute('aria-pressed','false')
  video.pause()
  video.classList.remove('playing')
  video.removeAttribute('src')
  video.load()
}

export function playSetupSample(song: Song) {
  const video = previews.get(song.id)
  const url = song.r2?.preview || song.preview
  if (!video || !url || muted || document.hidden) return stopSample()
  if (active !== video) stopSample()
  clearTimeout(hoverTimer)
  preparing = true
  active = video
  if (!video.src || video.error) video.src = url
  void playSample(video)
}

function stopHover() {
  if (!preparing) stopSample()
}

function sample(video: HTMLVideoElement, url: string) {
  if (active === video || document.hidden || document.querySelector('dialog[open]')) return
  stopSample()
  active = video
  hoverTimer = window.setTimeout(()=>{
    video.src = url
    void playSample(video)
  },250)
}

async function playSample(video: HTMLVideoElement) {
  video.muted = muted
  try {
    await video.play()
    if (active !== video) return
    blocked = false
    updateSound()
  } catch (error) {
    if (active !== video || !(error instanceof DOMException) || error.name !== 'NotAllowedError') return
    blocked = true
    updateSound()
    await video.play().catch(() => {})
  }
}

const grid = document.querySelector<HTMLElement>('#songs')!
const fitness = document.querySelector<HTMLButtonElement>('#fitness')!
const workouts = document.querySelector<HTMLElement>('#workouts')!
const durations = document.querySelector<HTMLElement>('#durations')!
const level = document.querySelector<HTMLSelectElement>('#level')!
const sort = document.querySelector<HTMLSelectElement>('#sort')!
const editor = document.querySelector<HTMLDialogElement>('#editor')!
const form = document.querySelector<HTMLFormElement>('#new-song')!
const note = document.querySelector<HTMLElement>('#library-note')!
let playSong: (song: Song) => void
let playWorkout: (workout: Workout) => void

export function trackHash(song: Song) {
  return '#track/'+encodeURIComponent(song.id)
}

let copiedTimer = 0
async function shareSong(song: Song) {
  stopSample()
  const url = shareLink(trackHash(song))
  event(song,'share_click')
  if (navigator.share) {
    try {
      await navigator.share({title:song.title+' · MOVE!', url})
      return
    } catch (error) {
      if (error instanceof DOMException && error.name==='AbortError') return
    }
  }
  try {
    await navigator.clipboard.writeText(url)
    const copied = document.querySelector<HTMLElement>('#link-copied')!
    copied.textContent = UI.linkCopied
    clearTimeout(copiedTimer)
    copiedTimer = window.setTimeout(()=>{ copied.textContent = '' },2500)
  } catch {
    window.prompt(UI.copyLink,url)
  }
}

export function showFitness(active: boolean) {
  if (!workouts.hidden === active) return
  workouts.hidden = !active
  fitness.ariaPressed = String(active)
  fitness.querySelector('span')!.textContent = active ? '← '+UI.dances : UI.fitness
  document.querySelector('#catalog-title')!.textContent = active ? UI.fitness : UI.choose
  sort.value = 'all'
  level.value = ''
  note.textContent = ''
}

function renderDurations() {
  durations.replaceChildren()
  for (const minutes of [5,10,15,20,30]) {
    const workout = new Workout(plan(songs,minutes))
    const button = document.createElement('button')
    button.disabled = !workout.queue.length
    if (!button.disabled) button.dataset.choice = 'workout-'+minutes
    button.innerHTML = `<i data-lucide="shuffle"></i><b>${minutes}</b> ${UI.minutes}<small></small>`
    if (!button.disabled) {
      button.querySelector('small')!.textContent = `♪ ${workout.queue.length} · ${clock(workout.duration)}`
      button.title = workout.queue.map(s=>s.title).join(' → ')
      button.onclick = () => playWorkout(workout)
    }
    durations.append(button)
  }
  createIcons({icons:{Shuffle}, root:durations})
}

export function renderCatalog() {
  stopSample()
  if (tvMode && sort.value==='mine') sort.value = 'all'
  visibleCovers.disconnect()
  previews.clear()
  grid.replaceChildren()
  const activeFitness = !workouts.hidden
  if (activeFitness) renderDurations()
  const items = songs.filter(s=>!!s.fitness === activeFitness && (level.value === '' || s.level === Number(level.value))
    && (sort.value !== 'mine' || s.personal) && (sort.value !== 'recent' || lastPlay(s)))
  if (sort.value === 'popular') items.sort((a,b)=>(popularity[b.id]||0)-(popularity[a.id]||0))
  if (sort.value === 'recent') items.sort((a,b)=>lastPlay(b)-lastPlay(a))
  for (const song of items) {
    const wrap = document.createElement('div')
    wrap.className = 'tile'
    const card = document.createElement('button')
    card.className = 'card'
    card.dataset.choice = song.id
    card.innerHTML = `
      <span class="difficulty"></span>
      <span class="clip-info">
        ${!tvMode && song.youtube ? '<span class="youtube" role="img" aria-label="YouTube" title="YouTube"></span>' : ''}
        ${!tvMode && song.rutube ? '<span class="rutube" role="img" aria-label="Rutube" title="Rutube"></span>' : ''}
        <span class="duration"></span>
      </span>
      <span class="details"><b></b><span></span></span>
      <span class="launch"><i data-lucide="play"></i></span>`
    card.querySelector('b')!.textContent = song.title
    card.querySelector('.details span')!.textContent = song.artist
    card.querySelector('.difficulty')!.textContent = [UI.freestyle,UI.easy,UI.medium,UI.hard][song.level]
    if (!song.personal) card.append(scoreBadge(song.id))
    card.querySelector('.duration')!.textContent = song.duration ? clock(song.duration) : ''
    if (!song.personal || song.youtube) card.prepend(songCover(song,grid.childElementCount))
    const url = song.r2?.preview || song.preview
    if (url) {
      const video = document.createElement('video')
      previews.set(song.id,video)
      video.playsInline = true
      video.preload = 'none'
      video.loop = true
      video.onstalled = video.onerror = () => {
        if (active !== video || !song.preview || video.src !== url || !song.r2?.preview) return
        video.src = song.preview
        void playSample(video)
      }
      card.append(video)
      const listen = document.createElement('button')
      listen.className = 'listen'
      listen.textContent = UI.listen
      listen.ariaLabel = UI.listen+' · '+song.title
      listen.setAttribute('aria-pressed','false')
      listen.onclick = () => {
        if (active===video) return stopSample()
        stopSample()
        active = video
        listen.setAttribute('aria-pressed','true')
        video.src = url
        void playSample(video)
      }
      wrap.append(listen)
      video.onplaying = () => { if (active === video) video.classList.add('playing') }
      card.onpointerenter = e => { if (e.pointerType !== 'touch') sample(video,url) }
      card.onfocus = () => { if (card.matches(':focus-visible')) sample(video,url) }
      card.onpointerleave = e => { if (e.pointerType!=='touch' && active===video) stopHover() }
      card.onblur = () => { if (active===video) stopHover() }
    }
    if (song.personal) {
      const remove = document.createElement('button')
      remove.title = UI.removeMine
      remove.className = 'remove'
      remove.innerHTML = '<i data-lucide="trash-2"></i>'
      remove.onclick = async () => {
        if (!confirm(UI.remove+song.title+UI.fromBrowser)) return
        await removeSong(song)
        renderCatalog()
      }
      wrap.append(remove)
    } else {
      const share = document.createElement('button')
      share.className = 'share'
      share.title = UI.shareTrack
      share.ariaLabel = UI.shareTrack+' · '+song.title
      share.innerHTML = '<i data-lucide="share-2"></i>'
      share.onclick = () => shareSong(song)
      wrap.append(share)
    }
    card.onclick = () => playSong(song)
    wrap.prepend(card)
    grid.append(wrap)
  }
  if (!items.length) {
    const empty = activeFitness && !level.value && sort.value==='all' ? UI.noPrograms : UI.empty
    grid.insertAdjacentHTML('beforeend',`<p class="empty">${tvMode ? UI.noServerTracks : empty}</p>`)
  }
  createIcons({icons:{Play,Trash2,Share2}, root:grid})
  focusCatalog()
}

const titleInput = form.querySelector<HTMLInputElement>('[name=title]')!
const linkInput = form.querySelector<HTMLInputElement>('[name=url]')!
const videoInput = form.querySelector<HTMLInputElement>('[name=video]')!
const category = form.querySelector<HTMLSelectElement>('[name=category]')!
const motionInput = form.querySelector<HTMLInputElement>('[name=file]')!
let suggested = ''
let lookup: AbortController | undefined
let debounce = 0

function openEditor() {
  stopSample()
  category.value = workouts.hidden ? 'dance' : 'fitness'
  editor.showModal()
  form.querySelector('.import-fields')!.scrollTop = 0
  if (videoInput.files?.length) titleInput.focus()
  else linkInput.focus()
}

function videoChanged() {
  cancelLookup()
  const file = videoInput.files?.[0]
  form.querySelectorAll<HTMLElement>('.online-only').forEach(item=>item.hidden=!!file)
  form.querySelector<HTMLElement>('#device-note')!.hidden = !file
  if (titleInput.value === suggested || !titleInput.value.trim()) {
    titleInput.value = suggested = file?.name.replace(/\.mp4$/i,'').slice(0,70) || ''
  }
}
videoInput.onchange = videoChanged
motionInput.onchange = async () => {
  const file = motionInput.files?.[0]
  if (!file || file.size>7_900_000) return
  try {
    const meta = JSON.parse(await file.text()).song
    if (!meta || file!==motionInput.files?.[0]) return
    if (meta.fitness===true) category.value = 'fitness'
    if (typeof meta.title==='string' && (!titleInput.value || titleInput.value===suggested)) {
      titleInput.value = suggested = meta.title.trim().slice(0,70)
    }
  } catch { /* The submit handler reports invalid files. */ }
}
document.querySelector<HTMLButtonElement>('#import')!.onclick = openEditor
function cancelLookup() {
  clearTimeout(debounce)
  lookup?.abort()
}
editor.addEventListener('close',cancelLookup)
linkInput.oninput = () => {
  cancelLookup()
  if (titleInput.value !== suggested && titleInput.value.trim()) return
  titleInput.value = suggested = ''
  const raw = linkInput.value.trim()
  if (!raw) return
  debounce = window.setTimeout(async ()=>{
    lookup = new AbortController()
    const signal = lookup.signal
    const name = await suggestTitle(raw,signal).catch(()=>undefined)
    if (name && !signal.aborted && !titleInput.value) titleInput.value = suggested = name
  },400)
}

export function catalog(launch: (song: Song) => void, start: (workout: Workout) => void) {
  playSong = launch
  playWorkout = start
  createIcons({icons:{Dumbbell},root:fitness})
  fitness.onclick = () => {
    showFitness(fitness.ariaPressed!=='true')
    renderCatalog()
  }
  sort.onchange = level.onchange = () => { note.textContent=''; renderCatalog() }
  form.onsubmit = async e => {
    e.preventDefault()
    const output = form.querySelector('output')!
    const submit = form.querySelector('button')!
    if (submit.disabled) return
    cancelLookup()
    submit.disabled = true
    output.textContent = ''
    try {
      const {song,warning} = await addSong(form)
      showFitness(!!song.fitness)
      note.textContent = song.device ? UI.deviceSaved : song.pending ? UI.savedLocal : UI.submitted
      if (warning) note.textContent += UI.skipped+warning
      sort.value = 'all'
      level.value = ''
      form.reset()
      suggested = ''
      videoChanged()
      form.querySelectorAll('details').forEach(section=>section.open=false)
      editor.close()
      renderCatalog()
    } catch (error) {
      if ((error as Error).name !== 'AbortError') {
        output.textContent = (error as Error).message
        output.scrollIntoView({block:'nearest'})
      }
    } finally { submit.disabled = false }
  }
  window.addEventListener('blur',stopHover)
  document.addEventListener('click',restorePreviewSound)
  document.addEventListener('keydown',restorePreviewSound)
  async function reload() {
    note.textContent = await refresh()
    useServerCatalog(tvMode)
    restoreBadges()
  }
  window.addEventListener('catalogchange',()=>reload().then(renderCatalog))
  return reload()
}
