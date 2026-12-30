import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createServer} from 'vite'

test('start, countdown pause, playback pause and return are distinct transitions',async t=>{
  const vite = await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},optimizeDeps:{noDiscovery:true}})
  t.after(()=>vite.close())
  const {initialSession,reduce}=await vite.ssrLoadModule('/src/client/state.ts')
  let state={...initialSession,phase:'catalog',players:1,session:0}
  const step=(type,phase,paused=false)=>{
    state=reduce(state,{type})
    assert.deepEqual([state.phase,state.paused],[phase,paused])
  }
  step('open','permission')
  step('camera','countdown')
  step('pause','ready')
  step('resume','countdown')
  step('play','dance')
  step('pause','dance',true)
  step('resume','dance')
  step('close','catalog')
  step('camera','catalog')
})
