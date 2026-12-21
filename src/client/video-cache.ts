/// <reference lib="webworker" />

const worker = self as unknown as ServiceWorkerGlobalScope
const blockSize = 1024 * 1024
const limit = 2_000_000_000
const cacheName = 'move-videos-v1'
const alternatives = new Map<string,{url:string,until:number}>()

worker.addEventListener('install',event=>event.waitUntil(worker.skipWaiting()))
worker.addEventListener('activate',event=>event.waitUntil(worker.clients.claim()))
worker.addEventListener('fetch',event=>{
  const {request} = event
  const url = new URL(request.url)
  const version = url.searchParams.get('v') || ''
  // Only immutable full videos. The browser handles previews and multipart ranges.
  if (request.method !== 'GET' || request.destination !== 'video' || url.protocol !== 'https:' ||
      !/^\/videos\/[\w-]+\.mp4$/.test(url.pathname) || !/^\d+-[a-f0-9]{32}$/.test(version)) return
  const [length,hash] = version.split('-')
  const size = Number(length)
  if (size > limit || size < 1) return
  const range = request.headers.get('Range')
  const match = range?.match(/^bytes=(\d+)-(\d*)$/)
  if (range && !match) return
  // HTTP ranges are inclusive. Everywhere below, end is the first byte outside the range.
  const start = Number(match?.[1] || 0)
  const end = match?.[2] ? Math.min(Number(match[2])+1,size) : size
  if (start>=end) return event.respondWith(new Response(null,{status:416,headers:{'Content-Range':'bytes */'+size}}))
  event.respondWith(video(event,size,hash,start,end))
})

// Storage failure is recoverable. Only complete blocks, including the short final one,
// may be reused after a seek. Keys always use the public URL, even when S3 served the bytes.
async function cachedBlock(cache:Cache, key:string, length:number) {
  const saved = await cache.match(key)
  if (!saved) return
  const bytes = await saved.arrayBuffer()
  if (bytes.byteLength===length) return new Uint8Array(bytes)
  await cache.delete(key)
  throw Error('Incomplete cached block')
}

async function openRange(source:string, signal:AbortSignal, start:number, end:number) {
  return fetch(source,{headers:{Range:`bytes=${start}-${end-1}`},credentials:'omit',cache:'no-store',signal})
}

function checkedReader(response:Response, hash:string, size:number, start:number, end:number) {
  if (response.status!==206 || !response.body || response.headers.get('ETag')!=='"'+hash+'"' ||
      response.headers.get('Content-Range')!==`bytes ${start}-${end-1}/${size}`) {
    throw Error('Unexpected R2 range response')
  }
  return response.body.getReader()
}

async function video(event: FetchEvent,size:number,hash:string,start:number,end:number) {
  const {url,headers} = event.request
  const cache = await caches.open(cacheName).catch(()=>undefined)
  const client = worker.clients.get(event.clientId)
  function report(kind:string, offset:number, status=0) {
    void client.then(c=>c?.postMessage({type:'video-cache',url,kind,offset,status}))
  }
  const partial = headers.has('Range')
  const responseHeaders = new Headers({'Content-Type':'video/mp4','Accept-Ranges':'bytes',
    'Content-Length':String(end-start),ETag:'"'+hash+'"'})
  if (partial) responseHeaders.set('Content-Range',`bytes ${start}-${end-1}/${size}`)

  // Fetch aligned blocks but forward only the slice requested by the player.
  let offset = Math.floor(start/blockSize)*blockSize
  const last = Math.min(size,Math.ceil(end/blockSize)*blockSize)
  const key = (at:number)=>url+'&block='+Math.floor(at/blockSize)
  const saved = alternatives.get(url)
  let source = saved && saved.until>Date.now() ? saved.url : url
  let abort = new AbortController()
  let stopped = false, retried = false, downloaded = false, hit = false
  let block = new Uint8Array(blockSize)
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  let until = offset

  // A network chunk can cross multiple block boundaries. Keep a partial block on
  // disconnect so the next request can resume at offset without replaying bytes.
  async function append(bytes:Uint8Array) {
    for (let i=0;i<bytes.length;) {
      const n = Math.min(bytes.length-i,blockSize-offset%blockSize)
      block.set(bytes.subarray(i,i+n),offset%blockSize)
      i+=n
      offset+=n
      if (offset%blockSize!==0 && offset!==size) continue
      const length = offset%blockSize || blockSize
      if (cache) await cache.put(key(offset-length),new Response(block.subarray(0,length)))
        .catch(()=>report('cache-error',offset))
      block = new Uint8Array(blockSize)
      retried = false
    }
  }

  async function readNetwork() {
    // One block for fast startup. Once playback is moving, fetch four at a time.
    const attempt = abort
    const timeout = setTimeout(()=>attempt.abort(),reader ? 6500 : source===url ? 5000 : 10000)
    let status = 0
    try {
      if (!reader) {
        until = Math.min(last,(Math.floor(offset/blockSize)+(downloaded && !retried ? 4 : 1))*blockSize)
        const response = await openRange(source,abort.signal,offset,until)
        status = response.status
        reader = checkedReader(response,hash,size,offset,until)
        if (source!==url && response.redirected) {
          source = response.url
          alternatives.set(url,{url:source,until:Date.now()+5*60_000})
          report('s3',offset,status)
        }
        if (!downloaded && cache) void trim(cache,url,size).catch(()=>report('cache-error',offset))
        downloaded = true
      }
      const {done,value} = await reader.read()
      if (done || !value.length || offset+value.length>until) throw Error('Incomplete R2 response')
      if (offset+value.length===until) reader=undefined
      return value
    } catch (error) {
      if (stopped) return
      report(abort.signal.aborted ? 'timeout' : 'error',offset,status)
      abort.abort()
      alternatives.delete(url)
      // One reconnect per incomplete block. Both routes point at the same R2 object.
      if (retried) throw error
      retried = true
      reader = undefined
      source = source===url ? '/api/r2/'+hash : url
      abort = new AbortController()
      await new Promise(resolve=>setTimeout(resolve,500))
      if (!stopped) report('resume',offset)
    } finally {
      clearTimeout(timeout)
    }
  }

  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (!stopped && offset<last) {
        const from = offset
        let bytes
        if (!reader && offset%blockSize===0 && cache) {
          bytes = await cachedBlock(cache,key(offset),Math.min(blockSize,size-offset))
            .catch(()=>{ report('cache-error',offset) })
        }
        if (stopped) return
        if (bytes) {
          if (!hit) report('hit',offset)
          hit = true
          offset+=bytes.length
        } else {
          bytes = await readNetwork()
          if (!bytes || stopped) continue
          await append(bytes)
        }
        if (stopped) return
        const requested = from<end && offset>start
        if (requested) controller.enqueue(bytes.subarray(Math.max(0,start-from),end-from))
        if (offset===last) {
          if (downloaded) report('received',offset)
          controller.close()
          return
        }
        if (requested) return
      }
    },
    cancel() {
      stopped = true
      abort.abort()
    },
  },new ByteLengthQueuingStrategy({highWaterMark:8*blockSize}))
  return new Response(body,{status:partial ? 206 : 200,headers:responseHeaders})
}

// Count each video once, even when it occupies many blocks. Prefer recent versions.
async function trim(cache:Cache, current:string, size:number) {
  const kept = new Map([[new URL(current).pathname,current]])
  let total = size
  for (const key of [...await cache.keys()].reverse()) {
    const url = new URL(key.url)
    url.searchParams.delete('block')
    if (!kept.has(url.pathname)) {
      const length = Number(url.searchParams.get('v')?.split('-')[0])
      if (total+length<=limit) {
        kept.set(url.pathname,url.href)
        total+=length
      }
    }
    if (kept.get(url.pathname)!==url.href) await cache.delete(key)
  }
}
