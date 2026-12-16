/// <reference lib="webworker" />

const worker = self as unknown as ServiceWorkerGlobalScope
const limit = 2_000_000_000
const cacheName = 'move-videos-v1'

worker.addEventListener('activate',event=>event.waitUntil(worker.clients.claim()))
worker.addEventListener('fetch',event=>{
  const {request} = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || !/^\/videos\/[^/]+\.mp4$/.test(url.pathname)) return
  const version = url.searchParams.get('v') || ''
  if (url.origin === worker.location.origin) {
    if (!/^\d+-\d+$/.test(version)) return
  } else if (url.protocol!=='https:' || request.destination!=='video' || !/^\d+-[a-f0-9]{32}$/.test(version)) return
  event.respondWith(video(event))
})

// Keep complete files only. A byte-range request can then seek anywhere in the cached Blob.
async function video(event: FetchEvent) {
  const {request} = event
  const range = request.headers.get('Range')
  const url = request.url
  let cache: Cache
  try { cache = await caches.open(cacheName) } catch { return fetch(request) }
  const hit = await cache.match(url).catch(()=>undefined)
  if (hit) {
    if (!range) return hit
    const bytes = /^bytes=(\d+)-(\d*)$/.exec(range)
    if (!bytes) return fetch(request)
    const blob = await hit.blob()
    const start = Number(bytes[1]), end = Math.min(Number(bytes[2] || Infinity),blob.size-1)
    if (start>end) return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+blob.size}})
    const headers = new Headers(hit.headers)
    headers.set('Content-Range',`bytes ${start}-${end}/${blob.size}`)
    headers.set('Content-Length',String(end-start+1))
    return new Response(blob.slice(start,end+1),{status:206,headers})
  }
  const abort = new AbortController()
  // Changing a no-cors media request can strip its Range header. Forward it explicitly.
  const remote = new URL(url).origin !== worker.location.origin
  const response = await fetch(url,{
    headers:range ? {Range:range} : {}, mode:remote ? 'cors' : 'same-origin',
    credentials:'omit',signal:abort.signal,cache:'no-store',
  }).catch(error=>{
    // Local development may be outside the bucket's CORS allowlist.
    if (remote && worker.location.hostname==='127.0.0.1') return fetch(request)
    throw error
  })
  const size = Number(response.headers.get('Content-Length'))
  const version = new URL(url).searchParams.get('v')!
  const etag = remote ? version.split('-')[1] : version
  if (response.type==='opaque') return response
  if (!response.ok || !response.body) return response
  // Keep the response URL consistent between the first chunk and subsequent seeks.
  if (!size || size>limit || !version.startsWith(size+'-') || response.headers.get('ETag') !== '"'+etag+'"' ||
      (response.status===206 && response.headers.get('Content-Range')!==`bytes 0-${size-1}/${size}`)) {
    return new Response(response.body,{status:response.status,headers:response.headers})
  }

  // Stream to disk and the player in one request. Stop both when the player drops the stream.
  const [play,save] = response.body.tee()
  const headers = new Headers(response.headers)
  headers.delete('Content-Range')
  event.waitUntil(cache.put(url,new Response(save,{headers})).then(()=>trim(cache)).catch(()=>{}))
  const reader = play.getReader()
  return new Response(new ReadableStream({
    async pull(controller) {
      const {done,value} = await reader.read()
      if (done) controller.close()
      else controller.enqueue(value)
    },
    cancel() {
      abort.abort()
      return reader.cancel()
    },
  }),{status:response.status,headers:response.headers})
}

async function trim(cache: Cache) {
  const paths = new Set<string>()
  let total = 0
  for (const key of [...await cache.keys()].reverse()) {
    const url = new URL(key.url)
    const size = Number(url.searchParams.get('v')!.split('-')[0])
    if (paths.has(url.pathname) || total+size>limit) await cache.delete(key)
    else {
      paths.add(url.pathname)
      total += size
    }
  }
}
