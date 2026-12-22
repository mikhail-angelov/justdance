import { readFileSync } from 'node:fs'
import express, { type Express } from 'express'

// Keep deployment settings out of the image. Never derive public links from a request's Host header.
export function siteTemplate(env: NodeJS.ProcessEnv, domain = env.SITE_DOMAIN) {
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
    .replaceAll('__REST_VIDEO__',env.FITNESS_REST_KEY?.trim() ? '/api/fitness/rest' : '')
    .replaceAll('__SPONSOR_URL__',()=>sponsor?.href.replaceAll('&','&amp;') || '')
}

export function serveSite(app: Express, env:NodeJS.ProcessEnv, assets:string) {
  const domain = env.EN_DOMAIN?.toLowerCase()
  const russian = siteTemplate(env)
  const english = siteTemplate(env,domain)
  for (const file of ['index.html','robots.txt','sitemap.xml']) {
    const source = readFileSync(assets+'/'+file,'utf8')
    const ru = russian(source)
    const en = english(file==='index.html' ? readFileSync(assets+'/en/index.html','utf8') : source)
    const paths = file==='index.html' ? ['/','/index.html'] : ['/'+file]
    app.get(paths,(req,res)=>{
      const useEnglish = domain && req.hostname.toLowerCase()===domain
      res.set('Content-Language',useEnglish ? 'en' : 'ru')
      res.set('Cache-Control','public, max-age=300').type(file).send(useEnglish ? en : ru)
    })
  }
  app.use('/en',(_req,res)=>res.sendStatus(404))
  app.use('/assets',express.static(assets+'/en/assets',{maxAge:'1y',immutable:true}))
}
