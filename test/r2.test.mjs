import {test} from 'node:test'
import assert from 'node:assert/strict'
import {R2} from '../src/server/r2.ts'

const settings = {
  R2_PUBLIC_URL:'https://cdn.example.com',R2_ACCOUNT_ID:'a'.repeat(32),
  R2_BUCKET:'test-bucket',R2_ACCESS_KEY_ID:'TESTKEY',R2_SECRET_ACCESS_KEY:'test-secret'
}
const hash = 'b'.repeat(32)
const video = settings.R2_PUBLIC_URL+'/videos/test-'+hash+'.mp4?v=100-'+hash

test('R2 GET matches the aws4fetch reference and refreshes in the last hour',()=>{
  let now = Date.parse('2026-01-02T03:04:05Z')
  const r2 = new R2(settings,()=>now)
  const link = r2.signVideo(video)
  const url = new URL(link)
  assert.equal(url.searchParams.get('X-Amz-Expires'),'432000')
  assert.equal(url.searchParams.get('X-Amz-Signature'),'98836c395fa5141736af9c38c6fec564b9cdf867196641067522915f82aff763')
  now+=429000000-3600000
  assert.equal(r2.signVideo(video),link)
  now+=3600000
  assert.notEqual(r2.signVideo(video),link)
})

test('links are restricted to immutable videos and assets on the configured origin',()=>{
  const r2 = new R2(settings)
  assert.equal(r2.signVideo(video.replace('cdn.','other.')),undefined)
  assert.equal(r2.signVideo(video.slice(0,-1)+'a'),undefined)
  assert.equal(r2.signAsset('other.bin'),undefined)
  assert.equal(new R2({}).signAsset(hash+hash+'.bin'),undefined)
  assert.equal(new URL(r2.signAsset(hash+hash+'.jpg')).pathname,'/test-bucket/assets/'+hash+hash+'.jpg')
})
