import {test} from 'node:test'
import assert from 'node:assert/strict'

// Exercise the service worker through fetch events, using real Response and ReadableStream.
let handle
const events = []
const files = new Map()
const cache = {
  async match(key) { return files.get(key)?.clone() },
  async put(key,value) { files.set(key,value) },
  async delete(key) { return files.delete(key.url || key) },
  async keys() { return [...files.keys()].map(url=>new Request(url)) }
}
globalThis.caches={open:async()=>cache}
globalThis.self={
  addEventListener(type,listener) { if (type==='fetch') handle=listener },
  clients:{get:async()=>({postMessage:event=>events.push(event)})}
}
await import('../src/client/video-cache.ts')

const hash = 'a'.repeat(32)
const block = 1024*1024
const video = (size,path='demo')=>'https://cdn.example.com/videos/'+path+'.mp4?v='+size+'-'+hash
function request(url,range) {
  let response
  const headers = new Headers(range ? {range} : {})
  handle({request:{url,headers,method:'GET',destination:'video'},respondWith(r){response=r}})
  return response
}
function partial(body,range,etag=hash) {
  return new Response(body,{status:206,headers:{ETag:'"'+etag+'"','Content-Range':'bytes '+range}})
}
test.beforeEach(()=>{ files.clear(); events.length=0 })

test('unsupported requests pass through and unsatisfiable ranges return 416', async ()=>{
  assert.equal(request('https://cdn.example.com/videos/preview.mp4'),undefined)
  assert.equal(request(video(6),'bytes=0-2,4-5'),undefined)
  assert.equal(request(video(6),'bytes=-2'),undefined)
  const response=await request(video(6),'bytes=7-')
  assert.equal(response.status,416)
  assert.equal(response.headers.get('content-range'),'bytes */6')
})

test('one byte requested, full block cached, seek and replay work offline',async t=>{
  const fetch=t.mock.method(globalThis,'fetch',async()=>partial('abcdef','0-5/6'))
  const url=video(6)
  const first=await request(url,'bytes=0-0')
  assert.equal(first.status,206)
  assert.equal(first.headers.get('content-range'),'bytes 0-0/6')
  assert.equal(await first.text(),'a')
  assert.equal(await (await request(url,'bytes=3-')).text(),'def')
  const replay=await request(url)
  assert.equal(replay.status,200)
  assert.equal(await replay.text(),'abcdef')
  assert.equal(fetch.mock.callCount(),1)
  assert(events.some(e=>e.kind==='hit'))
})

test('seek across a block boundary includes exactly the requested bytes',async t=>{
  const source = new Uint8Array(block+3)
  source.set([7,8,9,10],block-1)
  t.mock.method(globalThis,'fetch',async (_url,{headers})=>{
    const [,from,to]=headers.Range.match(/bytes=(\d+)-(\d+)/)
    return partial(source.slice(+from,+to+1),from+'-'+to+'/'+source.length)
  })
  const response=await request(video(source.length),'bytes='+(block-1)+'-'+(block+1))
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())],[7,8,9])
})

test('a short CDN response resumes from the first missing byte via signed R2',async t=>{
  const requests=[]
  t.mock.method(globalThis,'fetch',async (url,{headers})=>{
    requests.push([url,headers.Range])
    return requests.length===1 ? partial('abc','0-5/6') : partial('def','3-5/6')
  })
  const url=video(6)
  assert.equal(await (await request(url)).text(),'abcdef')
  assert.deepEqual(requests,[[url,'bytes=0-5'],['/api/r2/'+hash,'bytes=3-5']])
  assert.equal(await (await request(url)).text(),'abcdef')
  assert.equal(requests.length,2)
})

test('mismatched ETags never enter the cache, retries are bounded', async t=>{
  const fetch=t.mock.method(globalThis,'fetch',async()=>partial('stale!','0-5/6','b'.repeat(32)))
  await assert.rejects((await request(video(6))).text())
  assert.equal(fetch.mock.callCount(),2)
  assert.equal(files.size,0)
})

test('bad cached blocks and quota errors do not stop playback', async t=>{
  const url=video(6)
  files.set(url+'&block=0',new Response('bad'))
  t.mock.method(cache,'put',async()=>{throw Error('quota')})
  t.mock.method(globalThis,'fetch',async()=>partial('abcdef','0-5/6'))
  assert.equal(await (await request(url)).text(),'abcdef')
  assert.equal(files.size,0)
  assert.equal(events.filter(e=>e.kind==='cache-error').length,2)
})

test('cancelling a seek aborts the upstream fetch without reconnecting', async t=>{
  let started
  const signal=new Promise(resolve=>{started=resolve})
  const fetch=t.mock.method(globalThis,'fetch',async (_url,{signal})=>{
    started(signal)
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))
  })
  const result=await request(video(6))
  const upstream=await signal
  await result.body.cancel()
  assert(upstream.aborted)
  assert.equal(fetch.mock.callCount(),1)
})

test('after a timeout the worker uses the R2 redirect and keeps the original cache key',async t=>{
  const url=video(6,'timeout-test')
  const requests=[]
  t.mock.timers.enable({apis:['setTimeout']})
  t.mock.method(globalThis,'fetch',(source,{signal})=>{
    requests.push(source)
    if (source===url) return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))
    const result=partial('abcdef','0-5/6')
    Object.defineProperties(result,{redirected:{value:true},url:{value:'https://test.r2.example.org/video'}})
    return Promise.resolve(result)
  })
  const result=await request(url)
  const finished=result.text()
  await new Promise(resolve=>setImmediate(resolve))
  t.mock.timers.tick(5000)
  await new Promise(resolve=>setImmediate(resolve))
  t.mock.timers.tick(500)
  assert.equal(await finished,'abcdef')
  assert.deepEqual(requests,[url,'/api/r2/'+hash])
  assert(files.has(url+'&block=0'))
  assert(events.some(e=>e.kind==='timeout'))
  assert(events.some(e=>e.kind==='s3'))
})

test('eviction drops obsolete versions, counting all blocks of one video only once',async t=>{
  const current=video(6)
  const stale=video(5)
  const older=video(900000000,'older')
  const newer=video(1200000000,'newer')
  for (const url of [stale,older,newer]) {
    for(const n of [0,1]) files.set(url+'&block='+n,new Response('old'))
  }
  t.mock.method(globalThis,'fetch',async()=>partial('abcdef','0-5/6'))
  assert.equal(await (await request(current)).text(),'abcdef')
  assert.deepEqual([...files.keys()],[newer+'&block=0',newer+'&block=1',current+'&block=0'])
})
