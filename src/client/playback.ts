import type HlsPlayer from 'hls.js/light'
import type { Song } from '../types'
import { reportMedia } from './metrics'
import { tvMode } from './remote'
import { get } from 'idb-keyval'
import { loadAPI, rutubeFrame, rutubeMessage, sendRutube, rutube } from './sources'

const importHls = () => import('hls.js/light')

const video = document.querySelector<HTMLVideoElement>('#clip')!
const online = document.querySelector<HTMLElement>('#online')!
const source = document.querySelector<HTMLElement>('#source')!
const buttons = source.querySelectorAll('button')
const quality = source.querySelector<HTMLSelectElement>('#quality')!
const notice = document.querySelector<HTMLElement>('#notice')!
const report = document.querySelector<HTMLDetailsElement>('#source-report')!
const providers = [UI.server,'YouTube','Rutube'] as const
type Provider = typeof providers[number]
const youtubeErrors: Record<number,string> = {
  2:UI.badId, 5:UI.htmlError,
  100:UI.removed,
  101:UI.noEmbed, 150:UI.noEmbed,
  153:UI.siteUnknown,
}
const fileErrors: Record<number,string> = {
  1:UI.canceled, 2:UI.networkError, 3:UI.decodeError, 4:UI.formatError,
}

export function playback(finish: () => void, failed: (message: string) => void, isDance: () => boolean) {
  let song: Song
  let player: YT.Player | undefined
  let hls: HlsPlayer | undefined
  let frame: HTMLIFrameElement | undefined
  let request = 0, deadline = 0, animation = 0
  let playing = false
  let playingSince = 0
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
  let deviceUrl: string | undefined
  const retryDelays = [500, 1500]
  let retries = 0
  const errors = new Map<Provider,string>()
  let lastTime = 0
  let waitingAt = 0

  function mediaEvent(kind:string,offset=0,status=0) {
    if (!song?.r2 || current!==UI.server || !files.some(file=>new URL(file,location.href).href===video.currentSrc)) return
    let ahead = 0
    for (let i=0;i<video.buffered.length;i++) {
      if (video.buffered.start(i)<=video.currentTime && video.currentTime<=video.buffered.end(i)) {
        ahead = video.buffered.end(i)-video.currentTime
      }
    }
    const data = {kind,offset,status,retries,position:Math.floor(video.currentTime),
      buffer:Math.round(ahead*10)/10,ready:video.readyState,code:video.error?.code || 0,
      waitMs:waitingAt ? Math.round(performance.now()-waitingAt) : 0}
    reportMedia(song,data)
  }
  navigator.serviceWorker?.addEventListener('message',e=>{
    const data = e.data
    if (data?.type!=='video-cache' || data.url!==video.currentSrc) return
    if (data.kind==='resume' && !pausedByUser) armTimeout(15000)
    mediaEvent(data.kind,data.offset,data.status)
  })
  video.addEventListener('waiting',()=>{
    if (!waitingAt && !pausedByUser) waitingAt=performance.now()
  })
  video.addEventListener('stalled',()=>mediaEvent('stalled'))
  video.addEventListener('playing',()=>{
    if (waitingAt && performance.now()-waitingAt>=500) mediaEvent('playing')
    waitingAt=0
  })

  function summary() {
    return (tvMode ? [UI.server] : providers).map(p=>{
      let state = errors.get(p)
      if (!available.includes(p)) state = p===UI.server ? UI.noCatalogFile : UI.noLink
      else if (!state && current===p) state = advanced ? UI.playing : UI.connecting
      return p+' — '+(state || UI.unchecked)
    }).join('\n')
  }
  function showReport() {
    if (!errors.size) return
    const [provider,reason] = [...errors].at(-1)!
    report.hidden = false
    report.querySelector('summary')!.textContent = provider+' — '+reason+'. '+
      (advanced ? UI.resumeVia : UI.connectVia)+current+UI.endQuote
    report.querySelector('p')!.textContent = summary()
  }
  function armTimeout(ms?:number) {
    clearTimeout(deadline)
    // Let the worker try S3 first (5 s CDN timeout + 500 ms before resume).
    if (current===UI.server && song.r2 && !advanced && !video.readyState &&
        files[fileIndex]===song.r2.video && fileIndex+1<files.length) {
      ms ??= navigator.serviceWorker?.controller ? 7000 : 5000
    }
    ms ??= 15000
    if (!pausedByUser) deadline = window.setTimeout(()=>{
      fallback(advanced ? UI.stalled : UI.startTimeout+ms/1000+UI.seconds,true)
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
    waitingAt = 0
    position = 0
    const old = player
    player = frame = undefined
    old?.destroy()
    online.replaceChildren()
    video.onended = video.onerror = video.onloadedmetadata = video.onpause = video.onplay = null
    hls?.destroy()
    hls = undefined
    quality.hidden = true
    quality.onchange = null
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
    // A pending HLS or metadata request can fail after the TV app was hidden.
    if (tvMode && pausedByUser) {
      pending ??= current
      return
    }
    const time = advanced ? Math.max(position,0) : resumeAt
    if (current===UI.server && fileIndex+1 < files.length) {
      void start(current,time,fileIndex+1)
      return
    }
    if (current===UI.server && retry && retries < retryDelays.length) {
      mediaEvent('retry')
      const delay = retryDelays[retries++]
      close()
      position = time
      pending = current
      notice.textContent = UI.reconnecting
      deadline = window.setTimeout(()=>start(current,time,song.r2 ? 0 : fileIndex),delay)
      return
    }
    if (current===UI.server) mediaEvent('exhausted')
    errors.set(current,reason)
    const next = available.find(p=>!errors.has(p))
    if (next) void start(next,time)
    else failed(UI.cantPlay+song.title+UI.endTitle+summary())
  }
  function ended() {
    // A provider can report ENDED while loading. Allow for the last time update
    // arriving slightly before the end event, but never score a failed start.
    if (advanced && (!duration || position >= duration - 1)) finish()
    else fallback(UI.interrupted,true)
  }
  function watch() {
    if (!video.hidden && video.readyState >= 1) {
      const ready = !video.paused && video.readyState >= 3
      if (ready && !playing) playingSince = performance.now()
      playing = ready
      position = video.currentTime - offset
    } else if (player?.getCurrentTime && (playing || player.getPlayerState()===YT.PlayerState.PAUSED)) {
      position = player.getCurrentTime() - offset
      if (!duration && player.getDuration()>offset) duration = player.getDuration()-offset
    }
    if (duration && position >= duration) return ended()
    if (playing && position > resumeAt && (!advanced || Math.abs(position-lastTime) >= .5)) {
      lastTime = position
      if (position - resumeAt >= 5) retries = 0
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
  function syncControls() {
    if (!video.hidden) video.controls = !tvMode && !isDance()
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
        video.controls = !tvMode
        notice.textContent = tvMode ? UI.pressOk : UI.pressPlay
      } else fallback(UI.playerErrorOpen+error.name+')')
    })
  }
  function started() {
    if (!playing) playingSince = performance.now()
    playing = true
    armTimeout()
    notice.textContent = ''
  }
  function blocked() {
    if (pausedByUser) return
    if (files.length && !errors.has(UI.server)) {
      return fallback(UI.autoplay)
    }
    clearTimeout(deadline)
    notice.textContent=UI.pressProvider+current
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
          if (!pausedByUser) notice.textContent=UI.pressRutube
        }
        if (data?.state==='stopped') ended()
        break
      case 'player:adStart': playing=false; armTimeout(60000); break
      case 'player:error': {
        const code = String(data?.code ?? '').slice(0,20)
        const text = typeof data?.text==='string' && data.text.trim().slice(0,140)
        fallback((text || UI.playerError)+(code ? UI.code+code+')' : ''))
        break
      }
    }
  })

  function prepare(next:Song) {
    dispose()
    files = next.r2 ? [next.r2.video] : [next.video, tvMode ? undefined : next.local].filter((url): url is string => !!url)
    // A worker controlling the page may never handle this particular media request.
    const hash = next.r2?.video.match(/[?&]v=\d+-([a-f0-9]{32})(?:&|$)/)?.[1]
    if (hash) files.push('/api/r2/'+hash)
    if (next.hls && files.length) files.unshift(next.hls)
    fileIndex = 0
    retries = 0
  }
  function dispose() {
    close()
    if (deviceUrl) URL.revokeObjectURL(deviceUrl)
    deviceUrl = undefined
  }
  async function loadHls(url:string, track:Song) {
    const id = request
    function unavailable() {
      if (id!==request) return
      if (preloaded) {
        const next = preloaded
        close()
        preloaded = next
        video.src = files[++fileIndex]
      } else fallback(UI.formatError)
    }
    try {
      // Fetch all seven URLs once. Relative playlist paths lose the R2 signature.
      const signed = track.r2 ? fetch('/api/r2/hls/'+encodeURIComponent(track.id), {
        signal:AbortSignal.timeout(2000)
      }).then(r=>r.ok ? r.json() : undefined).catch(()=>undefined) : undefined
      const [{default:Hls}, links] = await Promise.all([importHls(), signed])
      if (id!==request) return
      if (!Hls.isSupported()) {
        if (video.canPlayType('application/vnd.apple.mpegurl')) video.src = url
        else unavailable()
        return
      }
      // Avoid queuing minutes of low-quality segments after a slow start.
      const stream = hls = new Hls({
        xhrSetup(xhr,src) {
          const name = new URL(src).pathname.split('/').pop()!
          if (links?.[name]) xhr.open('GET',links[name])
        },
        startLevel:0, maxBufferLength:12, maxMaxBufferLength:20, backBufferLength:30,
        abrEwmaFastVoD:2, abrEwmaSlowVoD:4,
      })
      stream.on(Hls.Events.ERROR,(_,error)=>{ if (error.fatal) unavailable() })
      stream.on(Hls.Events.MANIFEST_PARSED,()=>{
        const auto = new Option(UI.autoQuality,'-1')
        quality.replaceChildren(auto,...stream.levels.map((level,i)=>new Option(level.height+'p',String(i))))
        quality.hidden = stream.levels.length<2
        quality.onchange = ()=>{
          auto.text = UI.autoQuality
          stream.nextLevel = Number(quality.value)
        }
        stream.on(Hls.Events.LEVEL_SWITCHED,(_,data)=>{
          if (stream.autoLevelEnabled) auto.text = UI.autoQuality+' · '+stream.levels[data.level].height+'p'
        })
      })
      stream.loadSource(url)
      stream.attachMedia(video)
    } catch { unavailable() }
  }
  function preload(next:Song) {
    prepare(next)
    if (!files.length) return
    preloaded = next
    video.preload = 'auto'
    if (next.hls===files[0]) {
      void loadHls(next.hls,next)
      return
    }
    video.onerror = () => {
      if (fileIndex+1 < files.length) video.src = files[++fileIndex]
    }
    video.src = files[0]
    // Start the service worker's read-ahead during the countdown, before play().
    video.load()
  }

  async function start(provider:Provider, time:number, index=0) {
    const file = provider===UI.server ? files[index] : undefined
    const reuse = file && preloaded===song && !video.error
    if (!reuse) close()
    preloaded = undefined
    current=provider
    if (reuse) mediaEvent('preload')
    const id=request
    lastTime=resumeAt=position=time
    advanced=false
    fileIndex = index
    offset = provider==='Rutube' ? song.rutubeStart ?? song.start : song.start
    if (file && !song.device && (file!==song.local || !song.original)) offset = 0
    source.hidden=!!song.device
    highlight(provider)
    online.hidden=!!file
    video.hidden=!online.hidden
    showReport()
    armTimeout()
    watch()
    if (file) {
      syncControls()
      video.onpause=()=>{ if (advanced && !video.error) clearTimeout(deadline) }
      video.onplay=()=>armTimeout()
      const ready=()=>{
        video.onloadedmetadata=null
        if (time+offset>=video.duration) return fallback(UI.tooShort)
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
        let reason = fileErrors[code] || UI.unavailable
        const network = code===4 || code===2
        if (fileIndex+1===files.length && network && retries===retryDelays.length) {
          try {
            const r = await fetch(song.r2?.video || file,{method:'HEAD',signal:AbortSignal.timeout(2500)})
            if (!r.ok) reason = (r.status===404 ? UI.notFound : UI.loadError)+' (HTTP '+r.status+')'
          } catch { reason = UI.noResponse }
        }
        if (id===request) fallback(reason,network)
      }
      video.onended=ended
      if (!reuse) {
        if (file===song.hls) void loadHls(file,song)
        else video.src=file
      }
      if (video.readyState>=1) ready()
      else video.onloadedmetadata=ready
      return
    }
    if (!errors.size) notice.textContent=UI.connect+provider+'…'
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
          origin:location.origin, hl:UI.lang, playsinline:1, fs:0, controls:isDance()?0:1,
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
              notice.textContent=UI.loading
            } else if (data===YT.PlayerState.PAUSED) {
              if (advanced) clearTimeout(deadline)
              notice.textContent=UI.pause
            }
          },
          onAutoplayBlocked() {
            if (request!==id) return
            blocked()
          },
          onError({data}) {
            if (request===id) fallback((youtubeErrors[data] || UI.playerError)+UI.code+data+')')
          },
        },
      })
    } catch { if (id===request) fallback(UI.loadPlayerError) }
  }

  function highlight(choice?: Provider) {
    for (const button of buttons) {
      const active = button.textContent === choice
      button.setAttribute('aria-pressed',String(active))
      button.title = active ? UI.reloadVideo : UI.switchTo + button.textContent
    }
  }
  for (const button of buttons) {
    button.onclick=()=>{
      const choice = available.find(p=>p===button.textContent)
      if (!choice) return
      retries = 0
      errors.clear()
      report.hidden = true
      report.open = false
      if (pausedByUser) {
        pending = choice
        highlight(choice)
        notice.textContent = UI.afterPause + choice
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
    if (!tvMode && song.device) {
      const file = await get<Blob>('video:'+song.id).catch(()=>undefined)
      if (id!==request) return
      if (!file) return failed(UI.deviceError)
      deviceUrl = URL.createObjectURL(file)
      files = [deviceUrl]
    }
    if (files.length) available.push(UI.server)
    if (!tvMode && song.youtube) available.push('YouTube')
    if (!tvMode && song.rutube) available.push('Rutube')
    if (!available.length) return failed(UI.noSources+summary())
    for (const button of buttons) button.hidden = !available.some(p=>p===button.textContent)
    highlight()
    source.hidden = !!song.device
    if (!files.length && available.length===2) {
      notice.textContent=UI.checkingVideo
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
    open,close:dispose,play,preload,syncControls,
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
    get playingSince(){ return playingSince },
  }
}
