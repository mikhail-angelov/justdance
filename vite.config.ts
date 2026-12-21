import { defineConfig, loadEnv, type ViteDevServer, type PreviewServer } from 'vite'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createApp } from './src/server/app.ts'
import { siteTemplate } from './src/server/site.ts'
import { messages } from './src/messages.ts'

function mount(server: ViteDevServer | PreviewServer) {
  const dev = 'transformRequest' in server
  const env = {...process.env,...loadEnv(server.config.mode,process.cwd(),['SITE_DOMAIN','EN_DOMAIN','SPONSOR_URL','R2_PUBLIC_URL'])}
  const {app,close} = createApp(env,dev ? 'public' : 'dist',dev)
  server.httpServer?.once('close',close)
  server.middlewares.use(app)
}

function asset(file: string | URL) {
  const data = readFileSync(file)
  return { hash: createHash('sha256').update(data).digest('hex'), size: data.length }
}

export default defineConfig(({mode}) => {
  const english = mode === 'en'
  const labels = new Map(Object.entries(messages).map(([key,pair])=>[key,pair[english ? 1 : 0]]))
  return {
    build: {outDir:english ? 'dist/en' : 'dist', copyPublicDir:!english},
    define: {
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
        transformIndexHtml(html) {
          const env = loadEnv(mode,process.cwd(),['SITE_DOMAIN','EN_DOMAIN','SPONSOR_URL','R2_PUBLIC_URL'])
          return siteTemplate(env,english ? env.EN_DOMAIN : env.SITE_DOMAIN)(html)
        },
      },
      {
        name: 'analytics-html',
        apply: 'build',
        transformIndexHtml(html) {
          const snippet = process.env.ANALYTICS_HTML?.trim()
          return snippet ? html.replace('<body>', () => `<body>\n${snippet}`) : html
        },
      },
    ],
  }
})
