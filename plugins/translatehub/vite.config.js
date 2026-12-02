import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  plugins: [vue({ template: { compilerOptions: { isCustomElement: tag => tag === 'webview' } } })],
  build: {
    outDir: 'src-ztools/dist',
    rollupOptions: {
      input: {
        launcher: fileURLToPath(new URL('./index.html', import.meta.url)),
        window: fileURLToPath(new URL('./window.html', import.meta.url)),
      },
    },
  },
})
