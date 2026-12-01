import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  base: './',
  publicDir: false,
  plugins: [vue()],
  server: { host: '127.0.0.1', port: 6789, strictPort: true },
  build: { outDir: 'src-ztools/dist' },
})
