import { randomBytes } from 'node:crypto'
import type { Server } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'

type Endpoint = {
  phoneOrigin: string
  role?: 'host' | 'join'
  onCode?: (url:string)=>void
}

// Accept only control messages and the twelve body joints returned by pose.worker.
function validPose(body:unknown) {
  return Array.isArray(body) && body.length===12 && body.every(point=>
    Array.isArray(point) && point.length===3 && point.every(n=>Number.isFinite(n) && Math.abs(n)<=16384))
}
function relay(text:string, host:boolean) {
  const m = JSON.parse(text)
  if (host) {
    if (m.type==='sync' && Number.isFinite(m.at)) return {type:'sync',at:m.at}
    if (m.type==='run' && [0,1,2].includes(m.count) && Number.isSafeInteger(m.id)) {
      return {type:'run',count:m.count,id:m.id}
    }
  } else {
    if (m.type==='ready') return {type:'ready'}
    if (m.type==='clock' && Number.isFinite(m.at) && Number.isFinite(m.now)) return {type:'clock',at:m.at,now:m.now}
    if (m.type==='pose' && Number.isSafeInteger(m.id) && Number.isFinite(m.time) &&
        [m.width,m.height].every(n=>Number.isInteger(n) && n>0 && n<=4096) &&
        Array.isArray(m.poses) && m.poses.length<=2 && m.poses.every(validPose)) {
      return {type:'pose',id:m.id,time:m.time,width:m.width,height:m.height,poses:m.poses}
    }
  }
}

// One in-memory relay per process. The lab attaches two listeners to it.
export function phoneRelay() {
  const waiting = new Map<string,WebSocket>()
  const peers = new Map<WebSocket,WebSocket>()
  const counts = new Map<string,number>()
  const sockets = new WebSocketServer({noServer:true,maxPayload:4096})

  function connect(socket:WebSocket,endpoint:Endpoint,ip:string) {
    counts.set(ip,(counts.get(ip) || 0)+1)
    let waitingId = ''
    let host = false
    let alive = true
    let messages = 0
    let windowStart = Date.now()
    const heartbeat = setInterval(()=>{
      if (!alive) return socket.terminate()
      alive = false
      socket.ping()
    },10000)
    let timeout = setTimeout(()=>socket.close(1008),10000)
    socket.on('pong',()=>{ alive = true })
    socket.on('error',()=>socket.terminate())
    socket.on('close',()=>{
      clearTimeout(timeout)
      clearInterval(heartbeat)
      const remaining = counts.get(ip)!-1
      if (remaining) counts.set(ip,remaining)
      else counts.delete(ip)
      if (waitingId) waiting.delete(waitingId)
      const peer = peers.get(socket)
      peers.delete(socket)
      peer?.close()
    })
    socket.on('message',(data,binary)=>{
      if (socket.readyState!==socket.OPEN) return
      if (binary) return socket.close(1003)
      if (Date.now()-windowStart>=1000) {
        windowStart = Date.now()
        messages = 0
      }
      if (++messages>50) return socket.close(1008)
      try {
        const text = data.toString()
        const peer = peers.get(socket)
        if (peer) {
          const message = relay(text,host)
          if (!message) return socket.close(1008)
          if (peer.bufferedAmount>65536) return socket.close(1013)
          if (peer.bufferedAmount<16384 || message.type!=='pose') peer.send(JSON.stringify(message))
          return
        }
        const hello = JSON.parse(text)
        if (host || (endpoint.role && hello.type!==endpoint.role)) return socket.close(1008)
        if (hello.type==='host') {
          host = true
          const key = randomBytes(24).toString('base64url')
          waitingId = endpoint.phoneOrigin+'#'+key
          waiting.set(waitingId,socket)
          clearTimeout(timeout)
          timeout = setTimeout(()=>{
            if (waiting.delete(waitingId)) socket.close(1008)
          },120000)
          const url = endpoint.phoneOrigin+'/phone.html#'+key
          socket.send(JSON.stringify({type:'code',url}))
          endpoint.onCode?.(url)
          return
        }
        if (hello.type!=='join' || typeof hello.key!=='string') return socket.close(1008)
        const id = endpoint.phoneOrigin+'#'+hello.key
        const tv = waiting.get(id)
        if (!tv || tv.readyState!==tv.OPEN) return socket.close(1008)
        waiting.delete(id)
        clearTimeout(timeout)
        peers.set(tv,socket)
        peers.set(socket,tv)
        tv.send('{"type":"joined"}')
        socket.send('{"type":"joined"}')
      } catch { socket.close(1008) }
    })
  }

  return (server:Server,resolve:(origin:string)=>Endpoint|undefined,proxy=false)=>{
    server.on('upgrade',(req,socket,head)=>{
      const origin = req.headers.origin
      const endpoint = origin && resolve(origin)
      if (!endpoint || req.url!=='/phone-link' || req.headers.host!==new URL(origin).host ||
          (proxy && req.headers['x-forwarded-proto']!=='https')) {
        return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      }
      const ip = (proxy && req.headers['x-real-ip']?.toString()) || req.socket.remoteAddress || ''
      if (sockets.clients.size>=256 || (counts.get(ip) || 0)>=12) {
        return socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n')
      }
      sockets.handleUpgrade(req,socket,head,ws=>connect(ws,endpoint,ip))
    })
  }
}
