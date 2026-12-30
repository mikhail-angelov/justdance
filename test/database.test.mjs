import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {Database} from '../src/server/database.ts'

function database(t) {
  const root=mkdtempSync(join(tmpdir(),'move-db-'))
  const db=new Database(root)
  t.after(()=>{db.close();rmSync(root,{recursive:true})})
  return db
}

test('opening an old queue publishes exact known names without lowering existing records',t=>{
  const root=mkdtempSync(join(tmpdir(),'move-queue-'))
  t.after(()=>rmSync(root,{recursive:true}))
  new Database(root).close()
  const old=new DatabaseSync(join(root,'move.sqlite'))
  try {
    old.exec(`INSERT INTO high_scores VALUES ('one',X'01','Luna',900);
      INSERT INTO score_queue(song,player,name,points) VALUES
      ('one',X'01','Luna',800), ('two',X'02','Luna',1000), ('three',X'03','luna',1100)`)
  } finally { old.close() }
  const db=new Database(root)
  try {
    assert.deepEqual(db.highScores().map(r=>[r.song,r.points]),[['one',900],['two',1000]])
    assert.deepEqual(db.review().scores.map(r=>r.name),['luna'])
  } finally { db.close() }
})

test('nickname moderation protects replacements and only rejects the selected entry',t=>{
  const db=database(t)
  const player=Buffer.from('one')
  db.submitScore('a',player,'Old',100)
  const [old]=db.review().scores
  db.submitScore('a',player,'New',100)
  assert.equal(db.moderateScore(old.id,true),false)
  db.submitScore('b',player,'New',120)
  const [first,second]=db.review().scores
  assert.equal(db.moderateScore(first.id,false),true)
  assert.deepEqual(db.review().scores,[second])
  assert.equal(db.moderateScore(second.id,true),true)
  assert.equal(db.submitScore('b',player,'New',119),'lower')
  assert.equal(db.highScores()[0].points,120)
})

test('a full nickname queue still permits already approved names',t=>{
  const db=database(t)
  const player=Buffer.from('one')
  db.submitScore('a',player,'Luna',100)
  db.moderateScore(db.review().scores[0].id,true)
  for (let i=0;i<500;i++) db.submitScore(String(i),player,'New',110)
  assert.equal(db.submitScore('b',player,'New',130),'full')
  assert.equal(db.submitScore('b',player,'Luna',130),'published')
  assert.equal(db.queueSize(),500)
})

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
