import type { Song } from '../types'
import { suggestTitle, trackAsset, songs, refresh, lastPlay, popularity, addSong, removeSong } from './library'
import { createIcons, Play, Trash2 } from 'lucide'
const sound = document.querySelector<HTMLButtonElement>('#sound')!
const previews = new Map<string, HTMLVideoElement>()
// Start the timeout only when a lazy image is actually in view.
const visibleCovers = new IntersectionObserver(entries=>{
  for (const {target,isIntersecting} of entries) {
    if (!isIntersecting) continue
    const img = target as HTMLImageElement
    visibleCovers.unobserve(img)
    if (!img.complete) watchCover(img)
  }
})

function watchCover(img:HTMLImageElement) {
  const src = img.src
  window.setTimeout(()=>{
    if (img.isConnected && !img.complete && img.src===src) useBackup(img)
  },img.dataset.s3 ? 2500 : 4000)
}

function useBackup(img:HTMLImageElement) {
  if (img.dataset.s3) {
    img.src = img.dataset.s3
    delete img.dataset.s3
    watchCover(img)
    return
  }
  const url = img.dataset.backup
  if (!url) return img.remove()
  delete img.dataset.backup
  img.src = url
}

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
const level = document.querySelector<HTMLSelectElement>('#level')!
const sort = document.querySelector<HTMLSelectElement>('#sort')!
const editor = document.querySelector<HTMLDialogElement>('#editor')!
const form = document.querySelector<HTMLFormElement>('#new-song')!
const note = document.querySelector<HTMLElement>('#library-note')!
let playSong: (song: Song) => void

export function renderCatalog() {
  stopSample()
  visibleCovers.disconnect()
  previews.clear()
  grid.replaceChildren()
  const items = songs.filter(s=>(level.value === '' || s.level === Number(level.value))
    && (sort.value !== 'mine' || s.personal) && (sort.value !== 'recent' || lastPlay(s)))
  if (sort.value === 'popular') items.sort((a,b)=>(popularity[b.id]||0)-(popularity[a.id]||0))
  if (sort.value === 'recent') items.sort((a,b)=>lastPlay(b)-lastPlay(a))
  for (const song of items) {
    const wrap = document.createElement('div')
    wrap.className = 'tile'
    const card = document.createElement('button')
    card.className = 'card'
    card.innerHTML = `
      <span class="difficulty"></span>
      <span class="clip-info">
        ${song.youtube ? '<span class="youtube" role="img" aria-label="YouTube" title="YouTube"></span>' : ''}
        ${song.rutube ? '<span class="rutube" role="img" aria-label="Rutube" title="Rutube"></span>' : ''}
        <span class="duration"></span>
      </span>
      <span class="details"><b></b><span></span></span>
      <span class="launch"><i data-lucide="play"></i></span>`
    card.querySelector('b')!.textContent = song.title
    card.querySelector('.details span')!.textContent = song.artist
    card.querySelector('.difficulty')!.textContent = [UI.freestyle,UI.easy,UI.medium,UI.hard][song.level]
    const seconds = Math.round(song.duration)
    card.querySelector('.duration')!.textContent = seconds ? Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0') : ''
    const img = new Image()
    img.alt = ''
    if (grid.childElementCount < 4) img.fetchPriority = 'high'
    else if (grid.childElementCount >= 12) img.loading = 'lazy'
    if (!song.personal || song.youtube) {
      const local = song.personal ? 'https://i.ytimg.com/vi/'+song.youtube+'/hqdefault.jpg'
        : song.coverUrl || (song.base ? song.base+'/cover.jpg' : '/'+song.id+'.jpg')
      const asset = trackAsset(song,'jpg')
      if (asset) {
        img.dataset.s3 = asset.s3
        img.dataset.backup = local
        visibleCovers.observe(img)
      }
      img.onerror = () => useBackup(img)
      img.src = asset?.cdn || local
      card.prepend(img)
    }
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
      listen.setAttribute('aria-label',UI.preview+song.title)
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
    }
    card.onclick = () => playSong(song)
    wrap.prepend(card)
    grid.append(wrap)
  }
  if (!items.length) grid.insertAdjacentHTML('beforeend',`<p class="empty">${UI.empty}</p>`)
  createIcons({icons:{Play,Trash2}, root:grid})
}

const titleInput = form.querySelector<HTMLInputElement>('[name=title]')!
const linkInput = form.querySelector<HTMLInputElement>('[name=url]')!
let suggested = ''
let lookup: AbortController | undefined
let debounce = 0

function openEditor() {
  stopSample()
  editor.showModal()
  form.querySelector('.import-fields')!.scrollTop = 0
  linkInput.focus()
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

export function catalog(launch: (song: Song) => void) {
  playSong = launch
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
      note.textContent = song.pending ? UI.savedLocal : UI.submitted
      if (warning) note.textContent += UI.skipped+warning
      sort.value = 'all'
      level.value = ''
      form.reset()
      suggested = ''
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
    renderCatalog()
  }
  window.addEventListener('catalogchange',reload)
  return reload()
}
