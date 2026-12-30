import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync, writeFileSync, mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {request} from 'node:http'
import {once} from 'node:events'
import {createApp} from '../src/server/app.ts'
import {Database} from '../src/server/database.ts'

const password = 'local-test-password'
async function start(t, settings={}) {
  const root = mkdtempSync(join(tmpdir(),'move-test-'))
  const assets = join(root,'dist')
  mkdirSync(join(assets,'en'),{recursive:true})
  for (const file of ['index.html','en/index.html','robots.txt','sitemap.xml']) {
    writeFileSync(join(assets,file),file+' __SITE_ORIGIN__')
  }
  const {app,close} = createApp({MOVE_DATA:root, ADMIN_PASSWORD:password,...settings},assets)
  const server = app.listen(0,'127.0.0.1')
  t.after(async ()=>{
    await new Promise(resolve=>server.close(resolve))
    close()
    rmSync(root,{recursive:true})
  })
  await once(server,'listening')
  const base = 'http://127.0.0.1:'+server.address().port
  const get = (path,headers={})=>fetch(base+path,{headers,redirect:'manual'})
  const post = (path,body={},cookie='',headers={})=>fetch(base+'/api/'+path,{
    method:'POST',headers:{'Content-Type':'application/json',origin:base,cookie,...headers},body:JSON.stringify(body)
  })
  return {root,assets,get,post,base,server}
}

test('health checks SQLite, catalog returns songs and revalidates responses',async t=>{
  const {get}=await start(t)
  assert.equal((await get('/api/health')).status,204)
  const result=await get('/api/catalog')
  assert.equal(result.headers.get('cache-control'),'private, no-cache')
  assert.equal(result.headers.get('content-encoding'),'gzip')
  assert((await result.json()).songs.some(s=>s.id==='good-feeling'))
  assert.equal((await get('/api/unknown')).status,404)
})

async function login(post) {
  const result = await post('admin/login',{password})
  assert.equal(result.status,204)
  return result.headers.get('set-cookie').split(';')[0]
}

test('only an exact published nickname bypasses review, across players and songs',async t=>{
  const {root,post,get}=await start(t)
  const db=new Database(root)
  try {
    for (const id of ['short-one','short-two']) db.saveTrack({id,duration:5,level:1,trackUrl:'/track-assets/short.bin'},[])
  } finally { db.close() }
  const cookie=await login(post)
  const queue=async ()=>(await (await get('/api/admin/review',{cookie})).json()).scores
  const guest=(await get('/api/catalog')).headers.get('set-cookie').split(';')[0]
  const keys=[crypto.randomUUID(),crypto.randomUUID()]
  const score={id:'short-one',slot:0,keys,name:'Luna',points:900}
  const submit=async changes=>(await post('scores',{...score,...changes},guest)).status
  assert.equal(await submit({}),403)
  for (const id of ['short-one','short-two']) {
    for (const action of ['start','finish']) assert.equal((await post('events',{id,action},guest)).status,204)
  }
  assert.equal(await submit({}),202)
  const [original]=await queue()
  assert.equal(await submit({}),202)
  assert.deepEqual(await queue(),[original])
  const pending=await (await post('scores/board',{id:score.id,keys},guest)).json()
  assert.deepEqual(pending.pending,[{name:'Luna',points:900},null])
  assert.equal(await submit({slot:1}),202)
  const [first,second]=await queue()
  assert.equal((await post('admin/scores',{id:first.id,approve:true},cookie)).status,204)
  assert.deepEqual(await queue(),[])
  assert.equal((await post('admin/scores',{id:second.id,approve:true},cookie)).status,409)
  assert.equal(await submit({points:950}),201)
  assert.equal(await submit({keys:[keys[0],keys[0]],slot:1}),400)
  assert.equal(await submit({points:950}),409)
  const other={id:'short-two',keys:[crypto.randomUUID()]}
  assert.equal(await submit({...other,name:'luna'}),202)
  assert.equal((await queue()).length,1)
  assert.equal(await submit({...other,name:' Luna ',points:960}),201)
  assert.deepEqual(await queue(),[])
  const board=await (await post('scores/board',other,guest)).json()
  assert.deepEqual(board.pending,[null])
  assert.equal(board.rows[0].name,'Luna')
  assert.equal(board.rows[0].points,960)
  assert.equal(await submit(other),409)
  assert.equal(await submit({...other,points:1001}),400)
})

test('admin access needs a current session and logout invalidates it',async t=>{
  const {get,post}=await start(t)
  assert.equal((await get('/api/admin/review')).status,401)
  assert.equal((await post('admin/login',{password:'wrong'})).status,401)
  const cookie = await login(post)
  assert.equal((await get('/api/admin/review',{cookie})).status,200)
  assert.equal((await post('admin/logout',{},cookie)).status,204)
  assert.equal((await get('/api/admin/review',{cookie})).status,401)
})

test('playing does not renew admin access and activity cannot extend it past 12 hours',async t=>{
  const {get,post}=await start(t)
  const minute=60000
  t.mock.timers.enable({apis:['Date'],now:Date.now()})
  const cookie=await login(post)
  const review=async cookie=>(await get('/api/admin/review',{cookie})).status
  t.mock.timers.tick(20*minute)
  await get('/api/catalog',{cookie})
  t.mock.timers.tick(10*minute)
  assert.equal(await review(cookie),401)
  const active=await login(post)
  for(let i=1;i<36;i++) {
    t.mock.timers.tick(20*minute)
    assert.equal(await review(active),200)
  }
  t.mock.timers.tick(20*minute)
  assert.equal(await review(active),401)
})

test('only production limits login attempts, before parsing JSON, per forwarded IP', async t=>{
  const local=await start(t)
  for (let i=0;i<10;i++) assert.equal((await local.post('admin/login')).status,401)
  const {base}=await start(t,{NODE_ENV:'production',SITE_DOMAIN:'ru.example',EN_DOMAIN:'en.example'})
  const attempt=async (ip,host='ru.example',origin='https://'+host)=>{
    const req=request(base+'/api/admin/login',{method:'POST',headers:{host,origin,
      'x-forwarded-proto':'https','x-forwarded-for':ip,'content-type':'application/json'}})
    req.end('{')
    const [res]=await once(req,'response')
    res.resume()
    return res
  }
  assert.equal((await attempt('192.0.2.1','other.example')).statusCode,403)
  assert.equal((await attempt('192.0.2.1','ru.example','https://en.example')).statusCode,403)
  for (let i=0;i<8;i++) assert.equal((await attempt('192.0.2.1')).statusCode,400)
  const blocked=await attempt('192.0.2.1')
  assert.equal(blocked.statusCode,429)
  assert.ok(Number(blocked.headers['retry-after'])>0)
  assert.equal((await attempt('192.0.2.2','en.example')).statusCode,400)
})

test('API logs correlate requests with a rotating tag without exposing cookies or queries',async t=>{
  const {get}=await start(t,{NODE_ENV:'production',SITE_DOMAIN:'ru.example'})
  const rows=[]
  t.mock.method(console,'info',line=>rows.push(JSON.parse(line)))
  t.mock.timers.enable({apis:['Date'],now:Date.now()})
  const requestId='722c4996-6798-4647-b928-f412771a3fb4'
  const first=await get('/api/catalog?key=private-value',{'x-request-id':requestId})
  const cookie=first.headers.get('set-cookie').split(';')[0]
  await get('/api/catalog',{cookie})
  t.mock.timers.tick(7*86400000)
  await get('/api/catalog',{cookie})
  assert.equal(rows[0].request_id,requestId)
  assert.match(rows[0].session_tag,/^[a-f0-9]{16}$/)
  assert.equal(rows[1].session_tag,rows[0].session_tag)
  assert.notEqual(rows[2].session_tag,rows[0].session_tag)
  assert.ok(!JSON.stringify(rows).includes(cookie.split('=')[1]))
  assert.ok(!JSON.stringify(rows).includes('private-value'))
})

test('request limits reject invalid uploads and release slots on disconnect',async t=>{
  const {post,base,server}=await start(t)
  assert.equal((await post('events',{},'',{'content-encoding':'gzip'})).status,415)
  assert.equal((await post('events',{},'',{'content-type':'text/plain'})).status,415)
  assert.equal((await post('events',{id:'x'.repeat(1024)})).status,413)
  assert.equal((await post('admin/status',{id:'x'.repeat(4096)})).status,401)
  const read=request(base+'/api/health',{method:'GET',headers:{'content-length':1}})
  read.end('x')
  const [response]=await once(read,'response')
  response.resume()
  assert.equal(response.statusCode,400)

  async function upload() {
    const incoming=once(server,'request')
    const req=request(base+'/api/submissions',{method:'POST',headers:{origin:base,'content-type':'application/json'}})
    req.on('error',()=>{})
    req.write('{')
    const [,res]=await incoming
    return async ()=>{
      const closed=once(res,'close')
      req.destroy()
      await closed
    }
  }
  const cancel=await upload()
  const finish=await upload()
  try {
    const busy=await post('submissions')
    assert.equal(busy.status,503)
    assert.ok(Number(busy.headers.get('retry-after'))>0)
  } finally { await cancel() }
  try {
    assert.equal((await post('submissions')).status,400)
  } finally { await finish() }
})

test('playback telemetry and events validate input and count unique visitors',async t=>{
  const {post,get}=await start(t)
  const id='good-feeling'
  const event={id,kind:'playing',offset:0,status:206,retries:1,position:30,buffer:4,ready:4,code:0,waitMs:42}
  assert.equal((await post('media',event)).status,204)
  assert.equal((await post('media',{...event,id:'unknown-song'})).status,400)
  assert.equal((await post('events',{id:'unknown-song',action:'start'})).status,400)
  const personal='my-ef85ade8-33aa-4ba1-a621-70096a19caca'
  assert.equal((await post('events',{id:personal,action:'preview'})).status,204)
  assert.equal((await post('media',{...event,offset:-1})).status,400)
  assert.equal((await post('events',{id,action:'other'})).status,400)
  const guest = (await get('/api/catalog')).headers.get('set-cookie').split(';')[0]
  for (const action of ['start','start','finish','preview']) {
    assert.equal((await post('events',{id,action},guest)).status,204)
  }
  const cookie=await login(post)
  const {stats}=await (await get('/api/admin/review',{cookie})).json()
  assert.deepEqual(stats,[{song:id,starts:2,finishes:1,previews:1,visitors:1},
    {song:'@personal',starts:0,finishes:0,previews:1,visitors:1}])
})

test('submission retries are idempotent and rejecting removes the motion data',async t=>{
  const {post,get}=await start(t)
  const song={submissionId:'op-1',title:'Dance',youtube:'abcdefghijk'}
  const track={fps:10,frames:[Array(12).fill([10,20,1])]}
  assert.equal((await post('submissions',{song,track:{}})).status,400)
  assert.equal((await post('submissions',{song,track})).status,201)
  assert.equal((await post('submissions',{song,track})).status,200)
  const cookie=await login(post)
  const {rows}=await (await get('/api/admin/review',{cookie})).json()
  assert.equal(rows.length,1)
  const {id}=rows[0]
  const file=()=>get('/api/admin/file/'+id,{cookie}).then(r=>r.json())
  assert.deepEqual(await file(),{song,track})
  assert.equal((await post('admin/status',{id,status:'other'},cookie)).status,400)
  for(const status of ['accepted','rejected'])
    assert.equal((await post('admin/status',{id,status},cookie)).status,204)
  assert.deepEqual(await file(),{song,track:null})
  assert.equal((await get('/api/admin/file/1000',{cookie})).status,404)
  assert.equal((await post('submissions',{song:{...song,submissionId:'op-2'},track})).status,201)
})

test('support inbox validates, stores and removes a message',async t=>{
  const {get,post}=await start(t)
  const email='alice@example.org'
  assert.equal((await post('support',{email:'bad'})).status,400)
  assert.equal((await post('support',{email,message:' '})).status,400)
  assert.equal((await post('support',{email,message:' Hello '})).status,201)
  const cookie=await login(post)
  const messages=async ()=>(await (await get('/api/admin/review',{cookie})).json()).messages
  const [message]=await messages()
  assert.equal(message.message,'Hello')
  assert.equal((await post('admin/support/delete',{id:message.id},cookie)).status,204)
  assert.deepEqual(await messages(),[])
})

test('changes to video sources invalidate the warm catalog immediately',async t=>{
  const {get,post}=await start(t)
  const cookie=await login(post)
  const song=async ()=>(await (await get('/api/catalog')).json()).songs[0]
  const {id}=await song()
  const data={id,youtube:'abcdefghijk',start:2,rutubeStart:0}
  assert.equal((await post('admin/sources',{...data,start:-1},cookie)).status,400)
  assert.equal((await post('admin/sources',data,cookie)).status,204)
  assert.equal((await song()).youtube,data.youtube)
  assert.equal((await song()).start,2)
})

const hash='b'.repeat(32)
const name='c'.repeat(64)+'.bin'
const cdn='https://cdn.example.com'
const video=cdn+'/videos/test-'+hash+'.mp4?v=123-'+hash
const r2={R2_PUBLIC_URL:cdn,R2_ACCOUNT_ID:'a'.repeat(32),R2_BUCKET:'test',R2_ACCESS_KEY_ID:'abc',R2_SECRET_ACCESS_KEY:'xyz'}

test('importing from another connection refreshes the catalog, assets and signed redirects',async t=>{
  const {root,get}=await start(t,r2)
  await get('/api/catalog')
  const db=new Database(root)
  const song={id:'extra',trackUrl:'/track-assets/'+name,r2:{video},preview:'/track-assets/test.mp4'}
  try {
    db.saveTrack(song,[{name,body:Buffer.from('{}')},{name:'test.mp4',body:Buffer.from('012345')}])
  } finally { db.close() }
  assert.deepEqual((await (await get('/api/catalog')).json()).songs.at(-1),song)
  const redirect=await get('/videos/extra.mp4')
  assert.equal(redirect.status,307)
  assert.equal(redirect.headers.get('location'),video)
  assert.equal((await get('/videos/absent.mp4')).status,404)
  for(const path of ['/api/r2/'+hash,'/api/r2/assets/'+name]){
    const response=await get(path)
    assert.equal(response.status,307)
    const target=new URL(response.headers.get('location'))
    assert.equal(target.host,r2.R2_ACCOUNT_ID+'.r2.cloudflarestorage.com')
    assert(target.searchParams.has('X-Amz-Signature'))
  }
  for(const path of ['/api/r2/bad','/api/r2/'+'0'.repeat(32),'/api/r2/assets/unknown.bin','/track-assets/unknown'])
    assert.equal((await get(path)).status,404)
  assert.deepEqual(await (await get(song.trackUrl)).json(),{})
  const range=await get(song.preview,{Range:'bytes=1-3'})
  assert.equal(range.status,206)
  assert.equal(await range.text(),'123')
  assert.equal((await get(song.preview,{Range:'bytes=20-'})).status,416)
})

test('a configured CDN without credentials cannot issue a signed URL',async t=>{
  const {root,get}=await start(t,{R2_PUBLIC_URL:cdn})
  writeFileSync(join(root,'videos/r2.json'),JSON.stringify({'good-feeling':{video}}))
  assert.equal((await get('/api/r2/'+hash)).status,503)
})

test('local MP4 supports byte ranges and the server chooses the language by host',async t=>{
  const {root,get}=await start(t,{SITE_DOMAIN:'ru.example.org',EN_DOMAIN:'127.0.0.1'})
  writeFileSync(join(root,'videos/demo.mp4'),'01234')
  const part=await get('/videos/demo.mp4',{Range:'bytes=2-'})
  assert.equal(part.status,206)
  assert.equal(part.headers.get('content-range'),'bytes 2-4/5')
  assert.equal(await part.text(),'234')
  assert.equal((await get('/videos/demo.mp4',{Range:'bytes=7-'})).status,416)
  assert.equal((await get('/videos/absent.mp4')).status,404)
  assert.equal((await get('/')).headers.get('content-language'),'en')
  assert.equal(await (await get('/')).text(),'en/index.html https://127.0.0.1')
  assert.equal((await get('/en/index.html')).status,404)
})

test('built-in artwork and motion use published R2 objects without files in dist',async t=>{
  const {get,root}=await start(t,r2)
  mkdirSync(join(root,'videos/previews'),{recursive:true})
  writeFileSync(join(root,'videos/previews/good-feeling.mp4'),'test')
  const {songs}=await (await get('/api/catalog')).json()
  const song=songs.find(s=>s.id==='good-feeling')
  assert.match(song.preview,/^\/videos\/previews\/good-feeling\.mp4\?v=/)
  for(const [url,suffix] of [[song.coverUrl,'.jpg'],[song.trackUrl,'.bin']]) {
    const file=url.split('/').pop()
    assert(file.endsWith(suffix))
    assert.equal((await get(url)).headers.get('location'),cdn+'/assets/'+file)
    const signed=await get('/api/r2/assets/'+file)
    assert.equal(signed.status,307)
    assert.equal(new URL(signed.headers.get('location')).pathname,'/test/assets/'+file)
  }
})
