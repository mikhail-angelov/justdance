import type { Request, Response } from 'express'
import { statSync, type Stats } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { setTimeout as sleep } from 'node:timers/promises'

const bytesPerSecond = 500_000 // 4 Mbit/s per response
const startupBytes = 768 * 1024
const version = (file: Stats) => file.size+'-'+Math.trunc(file.mtimeMs)

export function versioned(path: string, url: string) {
  const file = statSync(path,{throwIfNoEntry:false})
  if (file?.isFile()) return url+'?v='+version(file)
}

export function serveVideo(directory: string) {
  return async (req: Request, res: Response) => {
    const id = String(req.params.id)
    if (!/^[\w-]{1,90}$/.test(id)) return res.sendStatus(404)
    const file = await open(join(directory,id+'.mp4')).catch(error=>{
      if (error.code !== 'ENOENT') throw error
    })
    if (!file) return res.sendStatus(404)
    try {
      const info = await file.stat()
      if (!info.isFile() || !info.size) return res.sendStatus(404)
      const tag = version(info)
      res.set({
        'Content-Type':'video/mp4', 'Accept-Ranges':'bytes', ETag:'"'+tag+'"',
        'Cache-Control':req.query.v === tag ? 'public, max-age=31536000, immutable' : 'no-cache',
        'Last-Modified':info.mtime.toUTCString(),
      })
      if (req.fresh) return res.status(304).end()
      const ifRange = req.get('if-range')
      const ranges = !ifRange || ifRange === res.get('ETag') || ifRange === res.get('Last-Modified')
        ? req.range(info.size) : undefined
      if (ranges === -1) return res.status(416).set('Content-Range','bytes */'+info.size).end()
      let start = 0, end = info.size - 1
      if (Array.isArray(ranges) && ranges.type === 'bytes' && ranges.length === 1) {
        start = ranges[0].start
        end = ranges[0].end
        res.status(206).set('Content-Range',`bytes ${start}-${end}/${info.size}`)
      }
      res.set('Content-Length',String(end-start+1))
      if (req.method === 'HEAD') return res.end()
      const stream = file.createReadStream({start,end,autoClose:false})
      await pipeline(stream, async function* (chunks, {signal} = {}) {
        // Let the player start immediately. Never accumulate credit during a pause.
        let burst = start === 0 ? startupBytes : 0
        for await (const chunk of chunks) {
          const free = Math.min(burst,chunk.length)
          burst -= free
          if (free < chunk.length) await sleep((chunk.length-free)*1000/bytesPerSecond,undefined,{signal})
          yield chunk
        }
      },res)
    } catch (error) {
      if (!res.destroyed) throw error
    } finally {
      await file.close()
    }
  }
}
