import { readFileSync } from 'node:fs'
import type { Express } from 'express'

// Keep deployment settings out of the image. Never derive public links from a request's Host header.
export function siteTemplate(env: NodeJS.ProcessEnv) {
  const domain = env.SITE_DOMAIN
  if (domain && !/^[a-z0-9.-]+$/i.test(domain)) throw Error('Invalid SITE_DOMAIN')
  const origin = domain ? 'https://'+domain : ''
  const assets = env.R2_PUBLIC_URL?.replace(/\/+$/,'') || ''
  if (assets && !/^https:\/\/[a-z0-9.-]+$/i.test(assets)) throw Error('Invalid R2_PUBLIC_URL')
  const sponsor = env.SPONSOR_URL ? new URL(env.SPONSOR_URL) : undefined
  if (sponsor && (sponsor.protocol !== 'https:' || sponsor.username || sponsor.password)) {
    throw Error('Invalid SPONSOR_URL')
  }
  return (source: string) => source.replaceAll('__SITE_ORIGIN__',origin)
    .replaceAll('__ASSET_ORIGIN__',assets)
    .replaceAll('__SPONSOR_URL__',()=>sponsor?.href.replaceAll('&','&amp;') || '')
}

export function serveSite(app: Express) {
  const render = siteTemplate(process.env)
  for (const file of ['index.html','robots.txt','sitemap.xml']) {
    const body = render(readFileSync('dist/'+file,'utf8'))
    const paths = file==='index.html' ? ['/','/index.html'] : ['/'+file]
    app.get(paths,(_req,res)=>res.set('Cache-Control','public, max-age=300').type(file).send(body))
  }
}
