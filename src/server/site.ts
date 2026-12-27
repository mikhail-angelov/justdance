import { readFileSync } from 'node:fs'
import { guideIntro, guides, type GuidePath } from './guides.ts'
import express, { type Express } from 'express'

// Keep deployment settings out of the image. Never derive public links from a request's Host header.
export function siteTemplate(env: NodeJS.ProcessEnv, en=false) {
  const domain = en ? env.EN_DOMAIN : env.SITE_DOMAIN
  for (const key of ['SITE_DOMAIN','EN_DOMAIN']) {
    if (env[key] && !/^[a-z0-9.-]+$/i.test(env[key])) throw Error('Invalid '+key)
  }
  const origin = domain ? 'https://'+domain : ''
  const assets = env.R2_PUBLIC_URL?.replace(/\/+$/,'') || ''
  if (assets && !/^https:\/\/[a-z0-9.-]+$/i.test(assets)) throw Error('Invalid R2_PUBLIC_URL')
  const sponsor = env.SPONSOR_URL ? new URL(env.SPONSOR_URL) : undefined
  if (sponsor && (sponsor.protocol !== 'https:' || sponsor.username || sponsor.password)) {
    throw Error('Invalid SPONSOR_URL')
  }
  return (source:string, path='/') => {
    if (Object.hasOwn(guides,path)) {
      const guide = path as GuidePath
      const {title,description} = guides[guide][en ? 'en' : 'ru']
      source = source.replace(/<title>.*?<\/title>/,`<title>${title} | MOVE!</title>`)
        .replace(/(<meta property="og:title" content=")[^"]*/,`$1${title} | MOVE!`)
        .replace(/(<meta (?:name="description"|property="og:description") content=")[^"]*/g,`$1${description}`)
        .replace(/<h1>([\s\S]*?)<\/h1>/,'<h2>$1</h2>')
        .replace('<!--guide-->',()=>guideIntro(guide,en))
    }
    if (env.SITE_DOMAIN && env.EN_DOMAIN) {
      source = source.replace('</head>',`  <link rel="alternate" hreflang="ru" href="https://${env.SITE_DOMAIN}${path}">
  <link rel="alternate" hreflang="en" href="https://${env.EN_DOMAIN}${path}">
</head>`)
    }
    return source.replaceAll('__PAGE_URL__',origin+path)
      .replaceAll('__SITE_ORIGIN__',origin)
      .replaceAll('__ASSET_ORIGIN__',assets)
      .replaceAll('__REST_VIDEO__',env.FITNESS_REST_KEY?.trim() ? '/api/fitness/rest' : '')
      .replaceAll('__SPONSOR_URL__',()=>sponsor?.href.replaceAll('&','&amp;') || '')
  }
}

export function serveSite(app: Express, env:NodeJS.ProcessEnv, assets:string) {
  const domain = env.EN_DOMAIN?.toLowerCase()
  const googleVerification = 'google26ef5d930a98175d.html'
  app.get('/'+googleVerification,(req,res)=>{
    if (req.hostname.toLowerCase()!==domain) return res.sendStatus(404)
    res.sendFile(googleVerification,{root:import.meta.dirname})
  })
  const russian = siteTemplate(env)
  const english = siteTemplate(env,true)
  const ruIndex = readFileSync(assets+'/index.html','utf8')
  const enIndex = readFileSync(assets+'/en/index.html','utf8')
  app.get('/phone.html',(req,res)=>{
    const en = domain && req.hostname.toLowerCase()===domain
    res.set('Cache-Control','no-store').set('Content-Language',en ? 'en' : 'ru')
    res.sendFile(en ? 'en/phone.html' : 'phone.html',{root:assets})
  })
  for (const path of ['/',...Object.keys(guides),'/robots.txt','/sitemap.xml']) {
    const file = path==='/robots.txt' || path==='/sitemap.xml'
    const source = file ? readFileSync(assets+path,'utf8') : ''
    const ru = russian(file ? source : ruIndex,path)
    const en = english(file ? source : enIndex,path)
    app.get(path==='/' ? ['/','/index.html'] : path,(req,res)=>{
      const useEnglish = domain && req.hostname.toLowerCase()===domain
      res.set('Content-Language',useEnglish ? 'en' : 'ru')
      res.set('Cache-Control','public, max-age=300').type(file ? path.slice(1) : 'html').send(useEnglish ? en : ru)
    })
  }
  app.use('/en',(_req,res)=>res.sendStatus(404))
  app.use('/assets',express.static(assets+'/en/assets',{maxAge:'1y',immutable:true}))
}
