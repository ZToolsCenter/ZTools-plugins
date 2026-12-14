import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueDevTools from 'vite-plugin-vue-devtools'

export default defineConfig({
  plugins: [vue(), vueDevTools()],
  base: './',
  // 清单、Logo 和 preload 由宿主直接加载，Vite 只构建页面。
  publicDir: false,
  build: {
    outDir: 'src-ztools/dist',
    emptyOutDir: true
  },
  server: {
    host: '127.0.0.1',
    port: 5178,
    strictPort: true
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    },
  },
})
