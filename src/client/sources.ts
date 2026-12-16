import type { Song } from '../types'

let loading: Promise<void> | undefined
export function loadAPI() {
  if (window.YT?.Player) return Promise.resolve()
  return loading ??= new Promise<void>((resolve, reject) => {
    Object.assign(window, { onYouTubeIframeAPIReady: () => resolve() })
    const script = document.createElement('script')
    script.src = 'https://www.youtube.com/iframe_api'
    script.onerror = () => {
      loading = undefined
      reject(new Error('YouTube API unavailable'))
    }
    document.head.append(script)
  })
}

export const rutube = 'https://rutube.ru'
type Sources = Pick<Song,'youtube'|'rutube'|'rutubeKey'|'start'|'rutubeStart'|'title'>

export function rutubeFrame(song: Sources, time: number, muted = false) {
  const frame = document.createElement('iframe')
  frame.title = song.title
  frame.allow = 'autoplay; fullscreen; encrypted-media; picture-in-picture'
  const url = new URL('/play/embed/'+song.rutube,rutube)
  if (song.rutubeKey) url.searchParams.set('p',song.rutubeKey)
  url.searchParams.set('autoplay','1')
  if (muted) url.searchParams.set('autostartmute','true')
  url.searchParams.set('t',String(Math.floor(time)))
  frame.src = url.href
  return frame
}

export function sendRutube(frame: HTMLIFrameElement, type: string, data = {}) {
  frame.contentWindow?.postMessage(JSON.stringify({type:'player:'+type,data}),rutube)
}

export function rutubeMessage(frame: HTMLIFrameElement, e: MessageEvent) {
  if (e.origin !== rutube || !frame.contentWindow || e.source !== frame.contentWindow) return
  try { return typeof e.data==='string' ? JSON.parse(e.data) : e.data } catch { return }
}

export async function verifySources(form: HTMLFormElement, song: Sources, previous?: Song) {
  const dialog = form.closest('dialog')!
  const output = form.querySelector('output')!
  const preview = document.createElement('div')
  preview.className = 'source-preview'
  const checks: ('YouTube'|'Rutube')[] = []
  if (song.youtube && (song.youtube !== previous?.youtube || song.start !== previous.start)) checks.push('YouTube')
  if (song.rutube && (song.rutube !== previous?.rutube || song.rutubeKey !== previous.rutubeKey ||
    song.rutubeStart !== previous.rutubeStart)) checks.push('Rutube')

  let unavailableSource: {service:string, message:string} | undefined
  for (const service of checks) {
    if (!dialog.open) throw new DOMException('','AbortError')
    const youtube = service === 'YouTube'
    const start = youtube ? song.start : song.rutubeStart ?? song.start
    output.textContent = 'Проверяем воспроизведение на '+service+'…'
    output.after(preview)
    preview.scrollIntoView({block:'nearest'})
    const controller = new AbortController()
    const {signal} = controller
    let player: YT.Player | undefined
    let timer = 0, poll = 0
    try {
      await new Promise<void>((resolve,reject)=>{
        const cancel = () => reject(new DOMException('','AbortError'))
        form.addEventListener('input',cancel,{signal})
        dialog.addEventListener('close',cancel,{signal})
        const fail = (message: string) => reject(Error(service+' — '+message+
          (previous && checks.length > 1 ? ' Можно убрать эту ссылку и оставить вторую.' : '')))
        const unavailable = () => fail('видео недоступно для просмотра в игре. Проверь ссылку или выбери другой ролик.')
        const timeout = () => fail('не удалось дождаться видео. Проверь подключение и повтори попытку.')
        const manual = () => { output.textContent = 'Нажми ▶ в плеере '+service+', чтобы проверить ролик.' }
        const checkStart = (duration: number) => {
          if (duration > 0 && start >= duration) fail('начало танца выходит за пределы видео.')
        }
        timer = window.setTimeout(timeout,15000)
        if (youtube) {
          loadAPI().then(()=>{
            if (signal.aborted) return
            const host = document.createElement('div')
            preview.append(host)
            player = new YT.Player(host,{
              videoId:song.youtube, width:'100%', height:'100%',
              playerVars:{origin:location.origin, playsinline:1, start:Math.floor(start)},
              events:{
                onReady({target}) {
                  if (signal.aborted) return
                  checkStart(target.getDuration())
                  target.mute()
                  target.playVideo()
                },
                onAutoplayBlocked() { if (!signal.aborted) manual() },
                onError({data}) {
                  if (data===101 || data===150) fail('ролик не воспроизводится во встроенном плеере. Попробуй другую запись.')
                  else unavailable()
                },
                onStateChange({target,data}) {
                  if (signal.aborted) return
                  clearInterval(poll)
                  if (data===YT.PlayerState.PLAYING) {
                    checkStart(target.getDuration())
                    poll = window.setInterval(()=>{
                      if (target.getCurrentTime() > start+.1) resolve()
                    },150)
                  }
                },
              },
            })
          }).catch(unavailable)
        } else {
          const frame = rutubeFrame(song,start,true)
          let playing = false
          window.addEventListener('message',e=>{
            const msg = rutubeMessage(frame,e)
            const data = msg?.data
            switch (msg?.type) {
              case 'player:ready':
              case 'player:init':
                sendRutube(frame,'mute')
                sendRutube(frame,'play')
                break
              case 'player:durationChange': checkStart(Number(data?.duration)); break
              case 'player:changeState':
                playing = data?.state==='playing'
                if (data?.state==='paused') manual()
                break
              case 'player:currentTime':
                if (playing && Number.isFinite(data?.time) && data.time > start+.1) resolve()
                break
              case 'player:adStart':
                playing = false
                clearTimeout(timer)
                timer = window.setTimeout(timeout,60000)
                break
              case 'player:error': unavailable(); break
            }
          },{signal})
          preview.append(frame)
        }
      })
    } catch (error) {
      // Only a new track can be saved with one of two submitted links.
      if (previous || checks.length < 2 || !(error instanceof Error) || error.name==='AbortError') throw error
      if (unavailableSource) throw Error(unavailableSource.message+' '+error.message)
      unavailableSource = {service,message:error.message}
    } finally {
      controller.abort()
      clearTimeout(timer)
      clearInterval(poll)
      player?.destroy()
      preview.remove()
      preview.replaceChildren()
      output.textContent = ''
    }
  }
  return unavailableSource?.service
}
