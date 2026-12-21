import type { Song } from '../types'
import { trackAsset } from './library'

// Start the timeout only when a lazy image is actually in view.
export const visibleCovers = new IntersectionObserver(entries=>{
  for (const {target,isIntersecting} of entries) {
    if (!isIntersecting) continue
    const img = target as HTMLImageElement
    visibleCovers.unobserve(img)
    if (!img.complete) watchCover(img)
  }
})

function watchCover(img:HTMLImageElement) {
  const src = img.src
  window.setTimeout(()=>{
    if (img.isConnected && !img.complete && img.src===src) useBackup(img)
  },img.dataset.s3 ? 2500 : 4000)
}

function useBackup(img:HTMLImageElement) {
  if (img.dataset.s3) {
    img.src = img.dataset.s3
    delete img.dataset.s3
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
  if (index < 4) img.fetchPriority = 'high'
  else if (index >= 12) img.loading = 'lazy'
  const local = song.personal ? 'https://i.ytimg.com/vi/'+song.youtube+'/hqdefault.jpg'
    : song.coverUrl || (song.base ? song.base+'/cover.jpg' : '/'+song.id+'.jpg')
  const asset = trackAsset(song,'jpg')
  if (asset) {
    img.dataset.s3 = asset.s3
    img.dataset.backup = local
    visibleCovers.observe(img)
  }
  img.onerror = () => useBackup(img)
  img.src = asset?.cdn || local
  return img
}
