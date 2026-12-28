import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { readFileSync } from 'node:fs'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [vue(), {
    name: 'pdfjs-license',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'licenses/pdfjs-dist.txt',
        source: 'PDF.js · Copyright 2024 Mozilla Foundation\n' + readFileSync('node_modules/pdfjs-dist/LICENSE', 'utf8')
      })
    }
  }],
  base: './',
  build: {
    outDir: 'src-ztools/dist',
    emptyOutDir: true
  }
})
