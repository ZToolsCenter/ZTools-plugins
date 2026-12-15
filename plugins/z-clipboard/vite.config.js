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
    emptyOutDir: true,
    rollupOptions: {
      // 多页：index 为主界面，mini 为置顶浮窗（由 createBrowserWindow 打开）
      input: {
        index: fileURLToPath(new URL('./index.html', import.meta.url)),
        mini: fileURLToPath(new URL('./mini.html', import.meta.url))
      }
    }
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
