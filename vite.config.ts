import { defineConfig, loadEnv, type ViteDevServer, type PreviewServer } from 'vite'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import songs from './songs.json' with { type: 'json' }
import { createApp } from './src/server/app.ts'
import { guides } from './src/server/guides.ts'
import { siteTemplate } from './src/server/site.ts'
import { messages } from './src/messages.ts'

const siteEnv = ['SITE_DOMAIN','EN_DOMAIN','SPONSOR_URL','R2_PUBLIC_URL','FITNESS_REST_KEY']

function mount(server: ViteDevServer | PreviewServer) {
  const dev = 'transformRequest' in server
  // Vite preview also connects directly, without the production reverse proxy.
  const env:NodeJS.ProcessEnv = {...process.env,...loadEnv(server.config.mode,process.cwd(),siteEnv),NODE_ENV:'development'}
  const {app,close} = createApp(env,dev ? 'public' : 'dist',dev)
  server.httpServer?.once('close',close)
  // R2 only allows the deployed sites as browser origins. Serve published
  // built-ins through Vite, preferring a matching copy from the local import.
  const dir = join(env.MOVE_DATA || join(homedir(),'.local/share/move-party'),'track-assets')
  const files = new Map<string,string>()
  for (const song of songs) {
    files.set(song.trackUrl,song.id+'.json')
    files.set(song.coverUrl,song.id+'.jpg')
  }
  server.middlewares.use(async (req,res,next)=>{
    const url = req.url?.split('?')[0] ?? ''
    const local = files.get(url)
    if (!local || (req.method!=='GET' && req.method!=='HEAD')) return next()
    const name = url.slice('/track-assets/'.length)
    const matches = (body:Buffer) => createHash('sha256').update(body).digest('hex')===name.split('.')[0]
    try {
      let data = await readFile(join(dir,local)).catch(()=>undefined)
      if (!data || !matches(data)) {
        if (!env.R2_PUBLIC_URL) return next()
        const upstream = await fetch(env.R2_PUBLIC_URL.replace(/\/+$/,'')+'/assets/'+name,{signal:AbortSignal.timeout(15000)})
        if (!upstream.ok) throw Error('HTTP '+upstream.status)
        data = Buffer.from(await upstream.arrayBuffer())
        if (!matches(data)) throw Error('Unexpected contents for '+name)
      }
      res.setHeader('Content-Type',name.endsWith('.bin') ? 'application/json' : 'image/jpeg')
      res.setHeader('Cache-Control','public, max-age=31536000, immutable')
      res.end(data)
    } catch (error) {
      console.warn('Cannot load '+name,error)
      res.statusCode = 502
      res.end()
    }
  })
  server.middlewares.use(app)
}

function asset(file: string | URL) {
  const data = readFileSync(file)
  return { hash: createHash('sha256').update(data).digest('hex'), size: data.length }
}

export default defineConfig(({mode}) => {
  const english = mode === 'en'
  const phone = mode === 'phone'
  const analytics = phone ? undefined : process.env.ANALYTICS_HTML?.trim()
  const counter = analytics?.match(/\bym\(\s*['"]?(\d+)['"]?\s*,\s*['"]init['"]/)
  const labels = new Map(Object.entries(messages).map(([key,pair])=>[key,pair[english ? 1 : 0]]))
  return {
    build: {
      outDir:phone ? 'local/phone/dist' : english ? 'dist/en' : 'dist',
      copyPublicDir:!english,
      rolldownOptions:{input:['index.html','phone.html']},
    },
    // The pose worker is loaded separately from the main entry point.
    optimizeDeps: {include:['@mediapipe/tasks-vision']},
    define: {
      'import.meta.env.VITE_METRIKA_ID': JSON.stringify(counter ? Number(counter[1]) : null),
      ...Object.fromEntries([...labels].map(([key,text])=>['UI.'+key,JSON.stringify(text)])),
      // CI checks the client without the model. Release builds include it.
      'import.meta.env.VITE_POSE': JSON.stringify(existsSync('public/pose.task') ? asset('public/pose.task') : {hash:'missing',size:0}),
      'import.meta.env.VITE_WASM': JSON.stringify(asset(new URL(import.meta.resolve('@mediapipe/tasks-vision/vision_wasm_module_internal.wasm')))),
    },
    worker: {
      format: 'es',
      rolldownOptions: {
        output: { entryFileNames: chunk => chunk.name==='video-cache' ? 'video-cache.js' : 'assets/[name]-[hash].js' },
      },
    },
    plugins: [
      {
        name: 'localize-html',
        transformIndexHtml: {
          order: 'pre',
          handler(html) {
            return html.replace(/{{(\w+)}}/g,(_,key)=>{
              const text = labels.get(key)
              if (!text) throw Error('Missing translation: '+key)
              return text.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;')
            })
          },
        },
      },
      { name: 'move-api', configureServer: mount, configurePreviewServer: mount },
      {
        name: 'local-site-settings',
        apply: 'serve',
        transformIndexHtml(html,ctx) {
          const env = loadEnv(mode,process.cwd(),siteEnv)
          const path = ctx.originalUrl?.split('?')[0].replace(/\/$/,'') || '/'
          return siteTemplate(env,english)(html,Object.hasOwn(guides,path) ? path : '/')
        },
      },
      {
        name: 'analytics-html',
        apply: 'build',
        transformIndexHtml(html,ctx) {
          return analytics && ctx.path==='/index.html' ? html.replace('<body>', () => `<body>\n${analytics}`) : html
        },
      },
    ],
  }
})
