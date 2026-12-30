import assert from 'node:assert/strict'
import {mkdtempSync, rmSync} from 'node:fs'
import {createRequire} from 'node:module'
import {homedir, tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {createServer} from 'vite'

const {chromium} = createRequire(import.meta.url)(join(homedir(),'.local/share/playwright/node_modules/playwright'))
const song = {id:'test',title:'Test',artist:'Test',level:0,freestyle:true,duration:120,video:'/videos/test.mp4'}
const summary = {total:100,cutoff:100,bestRank:1,leader:{name:'Luna',points:1000}}
const data = mkdtempSync(join(tmpdir(),'move-tv-'))
let browser, server

test.before(async ()=>{
  process.env.MOVE_DATA = data
  // Enter the real screens without decoding a video or starting a camera.
  server = await createServer({mode:'phone',logLevel:'error',server:{host:'127.0.0.1',port:0,hmr:false},
    plugins:[{name:'round-fixture',transform(code,id) {
      if (!id.endsWith('/src/client/main.ts')) return
      return code+`
        window.refreshTest = () => showHall(document.createElement('div'),()=>{})
        window.countdownTest = () => {
          mode(1)
          phone = {active:true,stop(){}}
          dispatch({type:'open',song:songs[0],preview:false})
          dispatch({type:'camera'})
        }
        window.finishTest = count => {
          const results = Array.from({length:count},(_,slot)=>({name:'Player '+slot,slot,points:15000-slot,rating:5,best:15}))
          state = {...state,phase:'dance',song:songs[0],round:{finish:()=>({results,duo:count===2})}}
          finish()
        }
      `
    }}]})
  await server.listen()
  browser = await chromium.launch({channel:'chrome'})
})
test.after(async ()=>{
  await browser?.close()
  await server?.close()
  rmSync(data,{recursive:true,force:true})
})

async function open(t,{remote=true,saved=true}={}) {
  const page = await browser.newPage({userAgent:'Mozilla/5.0 AndroidTV MOVE',viewport:{width:854,height:480},serviceWorkers:'block'})
  const errors = []
  page.on('pageerror',error=>errors.push(error.message))
  t.after(async ()=>{
    await page.close()
    assert.deepEqual(errors,[])
  })
  page.setDefaultTimeout(5000)
  await page.addInitScript(({remote,saved})=>{
    localStorage.setItem('move.tv',JSON.stringify(remote))
    if (saved) for (const i of [0,1]) localStorage.setItem('move.dancer.'+i,JSON.stringify({name:'Luna'}))
  },{remote,saved})
  const requests = []
  await page.route('**/*',route=>{
    const url = new URL(route.request().url())
    if (url.hostname!=='127.0.0.1' || route.request().resourceType()==='media') return route.abort()
    if (url.pathname==='/api/catalog') return route.fulfill({json:{songs:[song]}})
    if (url.pathname==='/api/scores/board') return route.fulfill({json:{summary,pending:[],rows:[]}})
    if (url.pathname==='/api/scores') {
      requests.push(route.request().postDataJSON().slot)
      return route.fulfill({status:201,body:''})
    }
    return route.continue()
  })
  await page.goto(server.resolvedUrls.local[0])
  await page.waitForSelector('#songs .card')
  return {page,requests,focus:()=>page.evaluate(()=>document.activeElement.id)}
}

test('delayed standings never turn replay into a submission',async t=>{
  const {page,requests,focus} = await open(t)
  const board = Promise.withResolvers()
  await page.route('**/scores/board',r=>board.resolve(r))
  await page.evaluate(()=>window.finishTest(1))
  assert.equal(await focus(),'again')
  await (await board.promise).fulfill({json:{summary,pending:[],rows:[]}})
  await page.waitForSelector('.publish .primary')
  assert.equal(await focus(),'again')
  await page.keyboard.press('Enter')
  assert.equal(await page.locator('#modal').isVisible(),false)
  assert.deepEqual(requests,[])
})

test('duet forms fit and each publication requires its own selection',async t=>{
  const {page,requests} = await open(t,{saved:false})
  await page.evaluate(()=>window.finishTest(2))
  await page.waitForSelector('.publish .primary')
  await page.evaluate(()=>document.fonts.ready)
  assert.equal(await page.locator('#modal').evaluate(d=>d.scrollHeight-d.clientHeight),0)
  for (const i of [0,1]) {
    const form=page.locator('.publish').nth(i)
    await form.locator('input').fill('Luna')
    await page.keyboard.press('Enter')
    assert.equal(await form.locator('.primary:focus').count(),1)
    assert.equal(requests.length,i)
    await page.keyboard.press('Enter')
    await form.locator('input').waitFor({state:'detached'})
    assert.deepEqual(requests,Array.from({length:i+1},(_,slot)=>slot))
  }
})

test('an uncertain result matches the published slot, name and points',async t=>{
  for (const [failure,points,expected] of [['lost',15000,'опубликован'],['conflict',15000,'опубликован'],['conflict',16000,'больше очков']]) {
    const {page}=await open(t)
    await page.evaluate(()=>window.finishTest(1))
    const form=page.locator('.publish')
    await form.waitFor()
    await page.route('**/scores/board',r=>r.fulfill({json:{summary,pending:[],rows:[{slot:0,name:'Luna',points}]}}))
    await page.route('**/api/scores',r=>failure==='lost' ? r.abort() : r.fulfill({status:409,json:{error:'scoreChanged'}}))
    await form.locator('.primary').click()
    await form.getByText(expected,{exact:false}).waitFor()
  }
})

test('a lost queue response is recovered only for the same nickname and score',async t=>{
  for (const name of ['Luna','Nova',null]) {
    const {page}=await open(t)
    await page.evaluate(()=>window.finishTest(1))
    const form=page.locator('.publish')
    await form.waitFor()
    await page.route('**/scores/board',r=>name ? r.fulfill({json:{summary,pending:[{name,points:15000}],rows:[]}}) : r.abort())
    await page.route('**/api/scores',r=>r.abort())
    await form.locator('.primary').click()
    if (name==='Luna') await form.getByText('отправлен на проверку',{exact:false}).waitFor()
    else await form.locator('.primary:enabled').waitFor()
  }
})

test('TV ready signal follows remote initialization even with navigation disabled',async t=>{
  for (const remote of [false,true]) {
    const {page,focus}=await open(t,{remote})
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.moveReady),'true')
    if (!remote) continue
    assert.equal(await focus(),'phone-link')
    await page.keyboard.press('ArrowDown')
    assert.equal(await page.locator('#songs .card:focus').count(),1)
    await page.evaluate(()=>window.countdownTest())
    assert.equal(await focus(),'start-now')
    await page.keyboard.press('Enter')
    assert.equal(await focus(),'pause')
  }
})

test('late catalog standings cannot overwrite a newer song badge',async t=>{
  const {page}=await open(t)
  const old = Promise.withResolvers()
  await page.route('**/scores/board',route=>route.request().postDataJSON().id ? route.fallback() : old.resolve(route))
  await page.evaluate(()=>{ window.allScores=window.refreshTest() })
  const pending = await old.promise
  await page.evaluate(()=>window.finishTest(1))
  await page.waitForSelector('.publish .primary')
  const badge=page.locator('#songs .score-badge')
  const current=await badge.textContent()
  assert.match(current,/👑/)
  await pending.fulfill({json:{test:{...summary,bestRank:3}}})
  await page.evaluate(()=>window.allScores)
  assert.equal(await badge.textContent(),current)
})

test('moderation updates only the matching entries and preserves source edits',async t=>{
  const {page}=await open(t)
  let reads=0
  const scores=['Luna','Nova','Luna'].map((name,id)=>({name,id,song:song.id,points:1000}))
  await page.route('**/admin/review',route=>{
    reads++
    return route.fulfill({json:{songs:[song],scores,stats:[],rows:[],messages:[]}})
  })
  const slow=Promise.withResolvers()
  await page.route('**/admin/scores',route=>route.request().postDataJSON().id===0 ?
    slow.resolve(route) : route.fulfill({status:204}))
  await page.locator('#admin').click()
  await page.locator('#admin-content details:has(form) summary').click()
  const draft=page.locator('#admin-content input[name=youtube]')
  await draft.fill('draft')
  const entries=page.locator('#admin-content .submission')
  await entries.nth(0).locator('button').first().click()
  const pending=await slow.promise
  await entries.nth(1).locator('button').last().click()
  await entries.filter({hasText:'Nova'}).waitFor({state:'detached'})
  await pending.fulfill({status:204})
  await entries.first().waitFor({state:'detached'})
  assert.equal(await draft.inputValue(),'draft')
  assert.equal(reads,1)
})
