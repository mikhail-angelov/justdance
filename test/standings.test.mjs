import assert from 'node:assert/strict'
import {test} from 'node:test'
import {isPublished,standing} from '../src/client/standings.ts'

test('place replaces only the current dancer and respects pending scores',()=>{
  const entry={slot:1,name:'Luna',points:900}
  const board={rows:[{...entry,slot:0},{...entry,points:800}],summary:{total:2,cutoff:850},pending:[null,null]}
  const dancer={...entry,points:950,previous:800}
  assert.deepEqual(standing(dancer,board),{position:1,total:2,climbedFrom:2,waiting:false,already:false,eligible:true})
  board.pending[1]={name:'Luna',points:950}
  assert.equal(standing(dancer,board).eligible,false)
  assert.equal(isPublished(board,entry),false)
  assert.equal(isPublished(board,{...entry,points:800,name:'Other'}),false)
  assert.equal(isPublished(board,{...entry,points:800}),true)
})
