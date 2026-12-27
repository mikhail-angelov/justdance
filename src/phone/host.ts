import qrCode from 'qrcode-generator'
import type { Pose } from '../types'
import './host.css'

type Callbacks = {
  connected(): void
  disconnected(active:boolean): void
  frame(poses:Pose[], width:number, height:number, capturedAt:number): void
}

export function setupPhone(button:HTMLButtonElement,callbacks:Callbacks) {
  const label = button.querySelector('span')!
  function showConnection(paired:boolean) {
    label.textContent = button.title = button.ariaLabel = paired ? UI.phoneRemove : UI.phoneCamera
    button.setAttribute('aria-pressed',String(paired))
    document.documentElement.classList.toggle('phone-connected',paired)
  }
  const dialog = document.createElement('dialog')
  dialog.id = 'phone-pair'
  dialog.className = 'ym-hide-content'
  dialog.innerHTML = `
    <h2>${UI.phoneCamera}</h2>
    <div class="qr"></div>
    <p role="status"></p>
    <button class="primary">${UI.close}</button>`
  document.body.append(dialog)
  const code = dialog.querySelector<HTMLElement>('.qr')!
  const note = dialog.querySelector('p')!
  const notice = document.querySelector<HTMLElement>('#library-note')!
  let socket: WebSocket | undefined
  let connected = false
  let active = false
  let run = 0
  let syncTimer = 0
  let frameTimer = 0

  function disconnect(message='') {
    const paired = connected
    const wasActive = active
    connected = active = false
    showConnection(false)
    clearInterval(syncTimer)
    clearTimeout(frameTimer)
    socket?.close()
    socket = undefined
    code.replaceChildren()
    if (dialog.open) note.textContent = message
    else notice.textContent = message
    if (paired) callbacks.disconnected(wasActive)
  }

  function pair() {
    let offset: number | undefined
    note.textContent = UI.phoneConnecting
    dialog.showModal()
    const ws = socket = new WebSocket('/phone-link')
    ws.onopen = ()=>ws.send('{"type":"host"}')
    ws.onclose = e=>{
      if (socket===ws) disconnect(e.code===1008 ? UI.phoneExpired : connected ? UI.phoneLost : UI.phoneUnavailable)
    }
    function sync() {
      if (ws.readyState===WebSocket.OPEN) ws.send(JSON.stringify({type:'sync',at:performance.now()}))
    }
    ws.onmessage = event=>{
      if (ws!==socket) return
      const msg = JSON.parse(event.data)
      if (msg.type==='code') {
        const qr = qrCode(0,'M')
        qr.addData(msg.url)
        qr.make()
        code.innerHTML = qr.createSvgTag({cellSize:6,margin:24,scalable:true})
        const url = new URL(msg.url)
        note.textContent = import.meta.env.MODE!=='phone' ? UI.phoneScan : url.hostname==='localhost'
          ? 'Открываем ссылку на телефоне через USB. Нажми «Включить камеру». Если браузер не открылся, отсканируй код за 2 минуты.'
          : 'Подключи телефон к Wi-Fi Mac и отсканируй код за 2 минуты. Открой в Chrome и разреши камеру. Локальный сертификат для '+url.host+'.'
      }
      if (msg.type==='joined') {
        code.replaceChildren()
        note.textContent = UI.phoneAllow
        sync()
        syncTimer = window.setInterval(sync,10000)
        frameTimer = window.setTimeout(()=>disconnect(UI.phoneTimeout),90000)
      }
      if (msg.type==='clock') {
        // Map the phone's capture clock onto the TV clock at the round-trip midpoint.
        offset = (msg.at+performance.now())/2 - msg.now
      }
      if (msg.type==='ready' && !connected) {
        clearTimeout(frameTimer)
        if (!dialog.open) return disconnect()
        connected = true
        showConnection(true)
        dialog.close()
        callbacks.connected()
        document.querySelector<HTMLElement>('.modes [aria-pressed=true]')?.focus()
        notice.textContent = UI.phoneConnected
      }
      if (msg.type!=='pose' || !active || msg.id!==run || offset===undefined) return
      const capturedAt = msg.time+offset
      if (performance.now()-capturedAt>1500) return
      clearTimeout(frameTimer)
      frameTimer = window.setTimeout(()=>disconnect(UI.phoneNoData),8000)
      callbacks.frame(msg.poses,msg.width,msg.height,capturedAt)
    }
  }

  dialog.querySelector('button')!.onclick = ()=>dialog.close()
  dialog.onclose = ()=>{ if (!connected && !dialog.open) disconnect() }
  window.addEventListener('pagehide',()=>disconnect())

  return {
    cancelPairing() {
      dialog.close()
    },
    toggle() {
      if (connected) disconnect(UI.phoneOff)
      else pair()
    },
    get connected() { return connected },
    get active() { return active },
    start(count:number) {
      active = true
      socket!.send(JSON.stringify({type:'run',count,id:++run}))
      frameTimer = window.setTimeout(()=>disconnect(UI.phoneNoData),15000)
    },
    stop() {
      if (!active) return
      active = false
      clearTimeout(frameTimer)
      socket?.send(JSON.stringify({type:'run',count:0,id:++run}))
    },
  }
}
