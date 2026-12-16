import type { Song } from '../types'
import { songs, refresh, lastPlay, popularity, addSong, removeSong } from './library'
import { createIcons, Play, Plus, Trash2 } from 'lucide'
const sound = document.querySelector<HTMLButtonElement>('#sound')!
let active: HTMLVideoElement | undefined
let muted = false
let blocked = false

function updateSound() {
  const audible = !muted && !blocked
  sound.setAttribute('aria-checked', String(audible))
  sound.querySelector('span')!.textContent = blocked ? 'Включить звук' : 'Звук превью'
  sound.title = audible ? 'Наведи на трек, чтобы послушать фрагмент' : 'Включить звук при наведении на трек'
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
  if (!active) return
  const video = active
  active = undefined
  video.pause()
  video.classList.remove('playing')
  video.removeAttribute('src')
  video.load()
}

function sample(video: HTMLVideoElement, url: string, start: number) {
  if (active === video || document.hidden || document.querySelector('dialog[open]')) return
  stopSample()
  active = video
  video.src = url
  video.currentTime = start
  void playSample(video)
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
  grid.innerHTML = '<button class="card new"><i data-lucide="plus"></i>Добавить трек</button>'
  grid.querySelector('button')!.onclick = () => editor.showModal()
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
    card.querySelector('.difficulty')!.textContent = ['Фристайл','Легко','Средне','Сложно'][song.level]
    const seconds = Math.round(song.duration)
    card.querySelector('.duration')!.textContent = seconds ? Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0') : ''
    const img = new Image()
    img.alt = ''
    img.loading = 'lazy'
    img.onerror = () => img.remove()
    if (!song.personal || song.youtube) {
      img.src = song.personal ? 'https://i.ytimg.com/vi/'+song.youtube+'/hqdefault.jpg'
        : song.base ? song.base+'/cover.jpg' : '/'+song.id+'.jpg'
      card.prepend(img)
    }
    const url = song.video || song.local
    if (url) {
      const offset = !song.video && song.original ? song.start : 0
      const start = offset + (song.duration < 30 ? song.duration / 4 : 10)
      const end = Math.min(start + 20, offset + song.duration)
      const video = document.createElement('video')
      video.playsInline = true
      video.preload = 'none'
      card.append(video)
      video.onplaying = () => { if (active === video) video.classList.add('playing') }
      video.ontimeupdate = () => {
        if (active === video && video.currentTime >= end) video.currentTime = start
      }
      video.onended = () => {
        if (active !== video) return
        video.currentTime = start
        void playSample(video)
      }
      card.onpointerenter = e => { if (e.pointerType !== 'touch') sample(video,url,start) }
      card.onfocus = () => { if (card.matches(':focus-visible')) sample(video,url,start) }
      card.onpointerleave = card.onblur = () => { if (active === video) stopSample() }
    }
    if (song.personal) {
      const remove = document.createElement('button')
      remove.title = 'Убрать из моих треков'
      remove.className = 'remove'
      remove.innerHTML = '<i data-lucide="trash-2"></i>'
      remove.onclick = async () => {
        if (!confirm('Удалить «'+song.title+'» из этого браузера?')) return
        await removeSong(song)
        renderCatalog()
      }
      wrap.append(remove)
    }
    card.onclick = () => {
      stopSample()
      playSong(song)
    }
    wrap.prepend(card)
    grid.append(wrap)
  }
  if (!items.length) grid.insertAdjacentHTML('beforeend','<p class="empty">Здесь пока нет треков</p>')
  createIcons({icons:{Play,Plus,Trash2}, root:grid})
}

export function catalog(launch: (song: Song) => void) {
  playSong = launch
  sort.onchange = level.onchange = () => { note.textContent=''; renderCatalog() }
  form.onsubmit = async e => {
    e.preventDefault()
    const output = form.querySelector('output')!
    const submit = form.querySelector('button')!
    if (submit.disabled) return
    submit.disabled = true
    output.textContent = ''
    try {
      const song = await addSong(form)
      note.textContent = song.pending ? 'Сохранено в браузере. Повторим отправку при следующем входе.' : 'Трек добавлен и отправлен на проверку'
      sort.value = 'all'
      level.value = ''
      form.reset()
      editor.close()
      renderCatalog()
    } catch (error) {
      if ((error as Error).name !== 'AbortError') output.textContent = (error as Error).message
    } finally { submit.disabled = false }
  }
  window.addEventListener('blur',stopSample)
  document.addEventListener('click',restorePreviewSound)
  document.addEventListener('keydown',restorePreviewSound)
  async function reload() {
    note.textContent = await refresh()
    renderCatalog()
  }
  window.addEventListener('catalogchange',reload)
  void reload()
}
