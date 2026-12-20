import type { Song } from '../types'

import { loadAPI, rutubeFrame, rutubeMessage, sendRutube, rutube } from './sources'

const video = document.querySelector<HTMLVideoElement>('#clip')!
const online = document.querySelector<HTMLElement>('#online')!
const source = document.querySelector<HTMLElement>('#source')!
const buttons = source.querySelectorAll('button')
const notice = document.querySelector<HTMLElement>('#notice')!
const report = document.querySelector<HTMLDetailsElement>('#source-report')!
const providers = ['Сервер','YouTube','Rutube'] as const
type Provider = typeof providers[number]
const youtubeErrors: Record<number,string> = {
  2:'неверный идентификатор ролика', 5:'ошибка воспроизведения HTML5',
  100:'ролик удалён или закрыт для просмотра',
  101:'встроенное воспроизведение недоступно', 150:'встроенное воспроизведение недоступно',
  153:'плеер не смог определить сайт',
}
const fileErrors: Record<number,string> = {
  1:'загрузка отменена', 2:'ошибка сети', 3:'не удалось декодировать видео', 4:'файл недоступен или формат не поддерживается',
}

export function playback(finish: () => void, failed: (message: string) => void, isDance: () => boolean) {
  let song: Song
  let player: YT.Player | undefined
  let frame: HTMLIFrameElement | undefined
  let request = 0, deadline = 0, animation = 0
  let playing = false
  let firstPlay: (()=>void) | undefined
  let offset = 0, position = 0, duration = 0
  let resumeAt = 0, advanced = false
  let current: Provider
  let pausedByUser = false
  let pending: Provider | undefined
  let available: Provider[] = []
  let files: string[] = []
  let fileIndex = 0
  let preloaded: Song | undefined
  let retried = false
  const errors = new Map<Provider,string>()
  let lastTime = 0

  function summary() {
    return providers.map(p=>{
      let state = errors.get(p)
      if (!available.includes(p)) state = p==='Сервер' ? 'нет файла в каталоге' : 'нет ссылки'
      else if (!state && current===p) state = advanced ? 'воспроизводится' : 'подключаем'
      return p+' — '+(state || 'не проверяли')
    }).join('\n')
  }
  function showReport() {
    if (!errors.size) return
    const [provider,reason] = [...errors].at(-1)!
    report.hidden = false
    report.querySelector('summary')!.textContent = provider+' — '+reason+'. '+
      (advanced ? 'Продолжаем через «' : 'Подключаем «')+current+'»'
    report.querySelector('p')!.textContent = summary()
  }
  function armTimeout(ms = 12000) {
    clearTimeout(deadline)
    if (!pausedByUser) deadline = window.setTimeout(()=>{
      fallback(advanced ? 'воспроизведение зависло' : 'видео не запустилось за '+ms/1000+' с',true)
    },ms)
  }

  function send(type:string,data = {}) {
    if (frame) sendRutube(frame,type,data)
  }
  function close() {
    request++
    preloaded = undefined
    clearTimeout(deadline)
    cancelAnimationFrame(animation)
    playing = false
    position = 0
    const old = player
    player = frame = undefined
    old?.destroy()
    online.replaceChildren()
    video.onended = video.onerror = video.onloadedmetadata = video.onpause = video.onplay = null
    video.pause()
    video.removeAttribute('src')
    video.load()
    video.hidden = true
    source.hidden = true
    pausedByUser = false
    pending = undefined
    notice.textContent = ''
    report.hidden = true
  }
  function fallback(reason:string, retry=false) {
    const time = advanced ? Math.max(position,0) : resumeAt
    if (current==='Сервер' && fileIndex+1 < files.length) {
      void start(current,time,fileIndex+1)
      return
    }
    if (current==='Сервер' && retry && !retried) {
      retried = true
      void start(current,time,fileIndex)
      return
    }
    errors.set(current,reason)
    const next = available.find(p=>!errors.has(p))
    if (next) void start(next,time)
    else failed('Не удалось воспроизвести «'+song.title+'».\n\n'+summary())
  }
  function ended() {
    // A provider can report ENDED while loading. Allow for the last time update
    // arriving slightly before the end event, but never score a failed start.
    if (advanced && (!duration || position >= duration - 1)) finish()
    else fallback('воспроизведение прервалось')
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
    if (playing && position > resumeAt && (!advanced || Math.abs(position-lastTime) >= .5)) {
      lastTime = position
      armTimeout()
      if (!advanced) {
        advanced = true
        firstPlay?.()
        firstPlay = undefined
        notice.textContent = ''
        showReport()
      }
    }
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
    armTimeout()
    if (frame) return send('play')
    if (current === 'YouTube') return player?.playVideo?.()
    const id = request
    video.play().catch(error => {
      if (request!==id || pausedByUser || error.name==='AbortError' || video.error) return
      if (error.name === 'NotAllowedError') {
        clearTimeout(deadline)
        video.controls = true
        notice.textContent = 'Нажми ▶ в плеере'
      } else fallback('ошибка плеера ('+error.name+')')
    })
  }
  function started() {
    playing = true
    armTimeout()
    notice.textContent = ''
  }
  function blocked() {
    if (pausedByUser) return
    if (files.length && !errors.has('Сервер')) {
      return fallback('автовоспроизведение заблокировано')
    }
    clearTimeout(deadline)
    notice.textContent='Нажми ▶ в плеере '+current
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
        if (data?.state==='paused' || data?.state==='pause') {
          playing=false
          if (advanced) clearTimeout(deadline)
          if (!pausedByUser) notice.textContent='Нажми ▶ в плеере Rutube'
        }
        if (data?.state==='stopped') ended()
        break
      case 'player:adStart': playing=false; armTimeout(60000); break
      case 'player:error': {
        const code = String(data?.code ?? '').slice(0,20)
        const text = typeof data?.text==='string' && data.text.trim().slice(0,140)
        fallback((text || 'ошибка плеера')+(code ? ' (код '+code+')' : ''))
        break
      }
    }
  })

  function prepare(next:Song) {
    close()
    files = [next.r2?.video,next.video,next.local].filter((url): url is string => !!url)
    fileIndex = 0
    retried = false
  }
  function preload(next:Song) {
    prepare(next)
    if (!files.length) return
    preloaded = next
    video.preload = 'auto'
    video.onerror = () => {
      if (fileIndex+1 < files.length) video.src = files[++fileIndex]
    }
    video.src = files[0]
  }

  async function start(provider:Provider, time:number, index=0) {
    const file = provider==='Сервер' ? files[index] : undefined
    const reuse = file && preloaded===song && !video.error
    if (!reuse) close()
    preloaded = undefined
    current=provider
    const id=request
    lastTime=resumeAt=position=time
    advanced=false
    fileIndex = index
    offset = provider==='Rutube' ? song.rutubeStart ?? song.start : song.start
    if (file && (file!==song.local || !song.original)) offset = 0
    source.hidden=false
    highlight(provider)
    online.hidden=!!file
    video.hidden=!online.hidden
    showReport()
    armTimeout(file && file===song.r2?.video ? 6000 : 12000)
    watch()
    if (file) {
      video.controls=!isDance()
      video.onpause=()=>{ if (advanced && !video.error) clearTimeout(deadline) }
      video.onplay=()=>armTimeout()
      const ready=()=>{
        video.onloadedmetadata=null
        if (time+offset>=video.duration) return fallback('ролик короче выбранного фрагмента')
        if (!song.duration) duration=video.duration-offset
        if (time+offset>0) video.currentTime=time+offset
        if (!pausedByUser) play()
      }
      video.onerror=async()=>{
        if (pausedByUser) {
          pending ??= current
          return
        }
        const code = video.error?.code || 0
        let reason = fileErrors[code] || 'видео недоступно'
        const network = code===4 || code===2
        if (fileIndex+1===files.length && network && retried) {
          try {
            const r = await fetch(file,{method:'HEAD',signal:AbortSignal.timeout(2500)})
            if (!r.ok) reason = (r.status===404 ? 'файл не найден' : 'ошибка загрузки')+' (HTTP '+r.status+')'
          } catch { reason = 'нет ответа при проверке файла' }
        }
        if (id===request) fallback(reason,network)
      }
      video.onended=ended
      if (!reuse) video.src=file
      if (video.readyState>=1) ready()
      else video.onloadedmetadata=ready
      return
    }
    if (!errors.size) notice.textContent='Подключаем '+provider+'…'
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
          origin:location.origin, playsinline:1, fs:0, controls:isDance()?0:1,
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
            else if (data===YT.PlayerState.BUFFERING) {
              if (advanced) armTimeout()
              notice.textContent='Загрузка…'
            } else if (data===YT.PlayerState.PAUSED) {
              if (advanced) clearTimeout(deadline)
              notice.textContent='Пауза'
            }
          },
          onAutoplayBlocked() {
            if (request!==id) return
            blocked()
          },
          onError({data}) {
            if (request===id) fallback((youtubeErrors[data] || 'ошибка плеера')+' (код '+data+')')
          },
        },
      })
    } catch { if (id===request) fallback('не удалось загрузить плеер') }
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
      errors.clear()
      report.hidden = true
      report.open = false
      if (pausedByUser) {
        pending = choice
        highlight(choice)
        notice.textContent = 'После паузы — ' + choice
      } else {
        void start(choice, Math.max(0,position))
      }
    }
  }
  async function open(next:Song,onStart:()=>void) {
    if (preloaded!==next) prepare(next)
    const id=request
    song=next
    firstPlay=onStart
    duration=next.duration
    position=0
    available=[]
    errors.clear()
    report.open = false
    if (files.length) available.push('Сервер')
    if (song.youtube) available.push('YouTube')
    if (song.rutube) available.push('Rutube')
    if (!available.length) return failed('У трека нет доступных источников.\n\n'+summary())
    for (const button of buttons) button.hidden = !available.some(p=>p===button.textContent)
    highlight()
    source.hidden = false
    if (!files.length && song.youtube && song.rutube) {
      notice.textContent='Проверяем доступность видео…'
      // Probe in this browser. Reachability alone doesn't guarantee an embeddable video.
      const probe = (url:string) => fetch(url,{mode:'no-cors',credentials:'omit',cache:'no-store',
        signal:AbortSignal.timeout(1600)}).then(()=>true,()=>false)
      const [yt,ru]=await Promise.all([probe('https://www.youtube.com/favicon.ico'),probe(rutube+'/favicon.ico')])
      if (id!==request) return
      if (!yt && ru) available.splice(0,2,'Rutube','YouTube')
    }
    start(available[0],0,fileIndex)
  }
  return {
    open,close,play,preload,
    syncControls() {
      if (!video.hidden) video.controls=!isDance()
    },
    pause() {
      pausedByUser = true
      clearTimeout(deadline)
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
