import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Database} from '../src/server/database.ts'

function database(t) {
  const root=mkdtempSync(join(tmpdir(),'move-db-'))
  const db=new Database(root)
  t.after(()=>{db.close();rmSync(root,{recursive:true})})
  return db
}

test('recording the thousandth event still succeeds during retention cleanup', t=>{
  const db=database(t)
  for(let i=0;i<1000;i++) db.event('dance','guest','start')
  assert.equal(db.review().stats[0].starts,1000)
})

test('a full queue accepts retries and rejection frees a slot',t=>{
  const db=database(t)
  const submit=id=>db.submit('guest',{submissionId:'op-'+id,title:'Dance'})
  for(let id=0;id<500;id++) assert.equal(submit(id),'created')
  assert.equal(submit(0),'duplicate')
  assert.equal(submit(500),'full')
  const {id}=db.review().rows[0]
  assert(db.setStatus(id,'rejected'))
  assert.equal(submit(500),'created')
  assert.equal(db.setStatus(id,'accepted'),false)
})

test('failed registration rolls back the assets as well as the catalog entry', t=>{
  const db=database(t)
  const song={id:'test'}
  song.loop=song
  assert.throws(()=>db.saveTrack(song,[{name:'a.bin',body:Buffer.from('{}')}]),TypeError)
  assert.equal(db.asset('a.bin'),undefined)
  assert.deepEqual(db.songs(),[])
})
