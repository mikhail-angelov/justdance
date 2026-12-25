import type { Song } from '../types'
import { trackAsset } from './library'

// Fetch the next row just before it scrolls into view.
export const visibleCovers = new IntersectionObserver(entries=>{
  for (const {target,isIntersecting} of entries) {
    if (!isIntersecting) continue
    const img = target as HTMLImageElement
    visibleCovers.unobserve(img)
    if (!img.isConnected) continue
    if (img.dataset.src) {
      img.src = img.dataset.src
      delete img.dataset.src
    }
    if (img.dataset.cdn && !img.complete) watchCover(img)
  }
},{rootMargin:'220px 0px'})

function watchCover(img:HTMLImageElement) {
  const src = img.src
  window.setTimeout(()=>{
    if (img.isConnected && !img.complete && img.src===src) useBackup(img)
  },img.dataset.cdn ? 2500 : 4000)
}

function useBackup(img:HTMLImageElement) {
  if (img.dataset.cdn) {
    img.src = img.dataset.cdn
    delete img.dataset.cdn
    watchCover(img)
    return
  }
  const url = img.dataset.backup
  if (!url) return img.remove()
  delete img.dataset.backup
  img.src = url
}

export function songCover(song:Song,index:number) {
  const img = new Image()
  img.alt = ''
  const local = song.personal ? 'https://i.ytimg.com/vi/'+song.youtube+'/hqdefault.jpg'
    : song.coverUrl || (song.base ? song.base+'/cover.jpg' : '/'+song.id+'.jpg')
  const asset = trackAsset(song,'jpg')
  if (asset) {
    img.dataset.cdn = asset.cdn
    img.dataset.backup = local
  }
  img.onerror = () => useBackup(img)
  const src = asset?.s3 || local
  if (index===0) {
    img.fetchPriority = 'high'
    img.src = src
  } else img.dataset.src = src
  visibleCovers.observe(img)
  return img
}
