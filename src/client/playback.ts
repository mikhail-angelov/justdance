import type { Song } from '../types'

import { loadAPI, rutubeFrame, rutubeMessage, sendRutube, rutube } from './sources'

const video = document.querySelector<HTMLVideoElement>('#clip')!
const online = document.querySelector<HTMLElement>('#online')!
const source = document.querySelector<HTMLElement>('#source')!
const buttons = source.querySelectorAll('button')
const notice = document.querySelector<HTMLElement>('#notice')!
type Provider = 'Сервер' | 'YouTube' | 'Rutube' | 'На устройстве'

export function playback(finish: () => void, failed: (message: string) => void) {
  let song: Song
  let player: YT.Player | undefined
  let frame: HTMLIFrameElement | undefined
  let request = 0, deadline = 0, animation = 0
  let playing = false, scored = false
  let offset = 0, position = 0, duration = 0
  let resumeAt = 0, advanced = false
  let current: Provider
  let pausedByUser = false
  let pending: Provider | undefined
  let available: Provider[] = []
  const tried = new Set<Provider>()

  function send(type:string,data = {}) {
    if (frame) sendRutube(frame,type,data)
  }
  function close() {
    request++
    clearTimeout(deadline)
    cancelAnimationFrame(animation)
    playing = false
    const old = player
    player = frame = undefined
    old?.destroy()
    online.replaceChildren()
    video.onended = video.onerror = video.onloadedmetadata = null
    video.pause()
    video.removeAttribute('src')
    video.load()
    video.hidden = true
    source.hidden = true
    pausedByUser = false
    pending = undefined
    notice.textContent = ''
  }
  function fallback(reason:string) {
    const next = available.find(p=>!tried.has(p))
    if (next) start(next,advanced ? Math.max(position,0) : resumeAt,reason)
    else failed(reason+'. Нет доступного источника для этого трека.')
  }
  function ended() {
    // A provider can report ENDED while loading. Allow for the last time update
    // arriving slightly before the end event, but never score a failed start.
    if (advanced && (!duration || position >= duration - 1)) finish()
    else fallback(current + ' — воспроизведение прервалось')
  }
  function watch() {
    if (!video.hidden && video.readyState >= 1) {
      playing = !video.paused && video.readyState >= 3
      position = video.currentTime - offset
    } else if (player?.getCurrentTime && (playing || player.getPlayerState()===YT.PlayerState.PAUSED)) {
      position = player.getCurrentTime() - offset
      if (!duration && player.getDuration()>offset) duration = player.getDuration()-offset
    }
    if (duration && position >= duration) return ended()
    if (playing && position > resumeAt) advanced = true
    const progress = duration ? Math.max(0,position/duration) : 0
    document.getElementById('bar')!.style.transform = 'scaleX(' + progress + ')'
    animation = requestAnimationFrame(watch)
  }
  function play() {
    pausedByUser = false
    if (pending) {
      void start(pending, Math.max(0,position))
      return
    }
    if (frame) return send('play')
    if (current === 'YouTube') return player?.playVideo?.()
    video.play().catch(error => {
      if (error.name === 'NotAllowedError') {
        video.controls = true
        notice.textContent = 'Нажми ▶ в плеере'
      }
    })
  }
  function started() {
    playing = true
    clearTimeout(deadline)
    notice.textContent = ''
  }

  window.addEventListener('message',e=>{
    if (!frame) return
    const msg = rutubeMessage(frame,e)
    const data = msg?.data
    switch (msg?.type) {
      case 'player:init':
        if (offset+position>0) send('setCurrentTime',{time:offset+position})
        send('play')
        break
      case 'player:durationChange':
        if (!song.duration && Number(data?.duration)>offset) duration=Number(data.duration)-offset
        break
      case 'player:currentTime':
        if (Number.isFinite(data?.time)) position=data.time-offset
        break
      case 'player:changeState':
        if (data?.state==='playing') started()
        if (data?.state==='paused') {
          playing=false
          clearTimeout(deadline)
          notice.textContent='Нажми ▶ в плеере Rutube'
        }
        if (data?.state==='stopped' && position>0) ended()
        break
      case 'player:adStart': playing=false; clearTimeout(deadline); break
      case 'player:error': fallback('Rutube недоступен'); break
    }
  })

  async function start(provider:Provider, time:number, message='') {
    close()
    current=provider
    tried.add(provider)
    const id=request
    resumeAt=position=time
    advanced=false
    const file = provider==='Сервер' ? song.video : provider==='На устройстве' ? song.local : undefined
    offset=provider==='Rutube' ? song.rutubeStart ?? song.start :
      provider==='Сервер' || (provider==='На устройстве' && !song.original) ? 0 : song.start
    source.hidden=false
    highlight(provider)
    online.hidden=!!file
    video.hidden=!online.hidden
    watch()
    if (file) {
      notice.textContent=message
      video.controls=!scored
      video.onloadedmetadata=()=>{
        video.currentTime=time+offset
        play()
      }
      video.onerror=()=>fallback(provider+' — видео недоступно')
      video.onended=ended
      video.src=file
      return
    }
    notice.textContent='Подключаем '+provider+'…'
    deadline=window.setTimeout(()=>fallback(provider+' не ответил'),11000)
    if (provider==='Rutube') {
      frame=rutubeFrame(song,time+offset)
      online.append(frame)
      return
    }
    try {
      await loadAPI()
      if (id!==request) return
      const host=document.createElement('div')
      online.append(host)
      const start = offset + time
      player=new YT.Player(host,{
        videoId:song.youtube, width:'100%',height:'100%',
        playerVars:{
          origin:location.origin, playsinline:1, fs:0, controls:scored?0:1,
          start:Math.floor(start), ...(duration ? {end:Math.ceil(offset+duration)} : {})
        },
        events:{
          onReady({target}) {
            if (request!==id) return
            if (!Number.isInteger(start)) target.seekTo(start,true)
            target.playVideo()
          },
          onStateChange({data}) {
            if (request!==id) return
            playing=false
            if (data===YT.PlayerState.PLAYING) started()
            else if (data===YT.PlayerState.ENDED) ended()
            else if (data===YT.PlayerState.BUFFERING) notice.textContent='Загрузка…'
            else if (data===YT.PlayerState.PAUSED) notice.textContent='Пауза'
          },
          onAutoplayBlocked() {
            if (request!==id) return
            clearTimeout(deadline)
            notice.textContent='Нажми ▶ в плеере YouTube'
          },
          onError({data}) { if (request===id) fallback('YouTube недоступен ('+data+')') },
        },
      })
    } catch { if (id===request) fallback('YouTube недоступен') }
  }

  function highlight(choice?: Provider) {
    for (const button of buttons) {
      const active = button.textContent === choice
      button.setAttribute('aria-pressed',String(active))
      button.title = active ? 'Перезагрузить видео с текущего места' : 'Переключить на ' + button.textContent
    }
  }
  for (const button of buttons) {
    button.onclick=()=>{
      const choice = available.find(p=>p===button.textContent)
      if (!choice) return
      tried.clear()
      if (pausedByUser) {
        pending = choice
        highlight(choice)
        notice.textContent = 'После паузы — ' + choice
      } else {
        void start(choice, Math.max(0,position))
      }
    }
  }
  async function open(next:Song,game:boolean) {
    close()
    const id=request
    song=next
    scored=game
    duration=next.duration
    position=0
    available=[]
    tried.clear()
    if (song.video) available.push('Сервер')
    if (song.youtube) available.push('YouTube')
    if (song.rutube) available.push('Rutube')
    if (song.local) available.push('На устройстве')
    for (const button of buttons) button.hidden = !available.some(p=>p===button.textContent)
    highlight()
    source.hidden = false
    if (!song.video && song.youtube && song.rutube) {
      notice.textContent='Проверяем доступность видео…'
      // Probe in this browser. Reachability alone doesn't guarantee an embeddable video.
      const probe = (url:string) => fetch(url,{mode:'no-cors',credentials:'omit',cache:'no-store',
        signal:AbortSignal.timeout(1600)}).then(()=>true,()=>false)
      const [yt,ru]=await Promise.all([probe('https://www.youtube.com/favicon.ico'),probe(rutube+'/favicon.ico')])
      if (id!==request) return
      if (!yt && ru) available.splice(0,2,'Rutube','YouTube')
    }
    start(available[0],0)
  }
  return {
    open,close,play,
    pause() {
      pausedByUser = true
      if (frame) send('pause')
      else if (!video.hidden) video.pause()
      else player?.pauseVideo?.()
      playing=false
    },
    get currentTime(){ return Math.max(0,position) },
    get duration(){ return duration || Math.max(1,position) },
    get paused(){ return !playing || position<0 },
  }
}
