import { defineConfig, type ViteDevServer, type PreviewServer } from 'vite'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createApi } from './src/server/api.ts'

function mount(server: ViteDevServer | PreviewServer) {
  server.middlewares.use(createApi())
}

function version(file: string | URL) {
  return createHash('sha256').update(readFileSync(file)).digest('hex').slice(0,16)
}

export default defineConfig({
  define: {
    // CI checks the client without the model. Release builds include it.
    'import.meta.env.VITE_POSE_VERSION': JSON.stringify(existsSync('public/pose.task') ? version('public/pose.task') : 'missing'),
    'import.meta.env.VITE_WASM_VERSION': JSON.stringify(version(new URL(import.meta.resolve('@mediapipe/tasks-vision/vision_wasm_module_internal.wasm')))),
  },
  worker: { format: 'es' },
  plugins: [
    { name: 'move-api', configureServer: mount, configurePreviewServer: mount },
    {
      name: 'analytics-html',
      apply: 'build',
      transformIndexHtml(html) {
        const snippet = process.env.ANALYTICS_HTML?.trim()
        return snippet ? html.replace('<body>', () => `<body>\n${snippet}`) : html
      },
    },
  ],
})
