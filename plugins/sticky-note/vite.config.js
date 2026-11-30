import { cp, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import sirv from 'sirv'
import { defineConfig } from 'vite'

const root = fileURLToPath(new URL('.', import.meta.url))
const output = path.join(root, 'src-ztools/dist')
const vditor = path.join(root, 'node_modules/vditor')

export default defineConfig({
  base: './',
  publicDir: false,
  server: { host: '127.0.0.1', port: 15186, strictPort: true },
  plugins: [
    vue(),
    {
      name: 'sticky-note-vditor-development',
      configureServer(server) {
        server.middlewares.use('/vditor', sirv(vditor))
      },
    },
    {
      name: 'sticky-note-vditor-assets',
      apply: 'build',
      async buildStart() {
        const manifest = JSON.parse(await readFile(path.join(root, 'src-ztools/plugin.json'), 'utf8'))
        const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
        if (manifest.version !== pkg.version) throw new Error('插件清单与 package.json 版本不一致')
      },
      async closeBundle() {
        await cp(path.join(vditor, 'dist'), path.join(output, 'vditor/dist'), { recursive: true })
        await cp(path.join(vditor, 'LICENSE'), path.join(output, 'vditor/LICENSE'))
      },
    },
  ],
  build: {
    outDir: output,
    emptyOutDir: true,
    rollupOptions: {
      input: [path.join(root, 'index.html'), path.join(root, 'float.html')],
      output: {
        manualChunks(id) {
          if (id.includes('/node_modules/vditor/')) return 'vditor'
        },
      },
    },
  },
})
