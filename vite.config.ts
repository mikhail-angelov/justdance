import { defineConfig, type ViteDevServer, type PreviewServer } from 'vite'
import { createApi } from './src/server/api.ts'

function mount(server: ViteDevServer | PreviewServer) {
  server.middlewares.use(createApi())
}

export default defineConfig({
  worker: { format: 'es' },
  plugins: [{ name: 'move-api', configureServer: mount, configurePreviewServer: mount }],
})
