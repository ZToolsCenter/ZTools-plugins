import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [vue()],
  base: './',
  build: {
    // Keep the 1,200+ material-icon-theme SVGs as cacheable asset files instead of
    // base64 data URLs inside the JS bundle.
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        // Keep large third-party libraries in separate long-lived chunks so
        // Rollup's 500 kB chunk warning reflects the app bundle accurately.
        manualChunks(id) {
          if (!id.includes('node_modules')) return
          if (id.includes('@codemirror') || id.includes('@lezer') || id.includes('codemirror')) {
            if (id.includes('@codemirror/lang-') || id.includes('@codemirror/legacy-modes')) return 'codemirror-languages'
            return 'codemirror-core'
          }
          if (id.includes('material-icon-theme')) {
            if (id.includes('/icons/')) return 'material-icons-assets'
            return 'material-icons'
          }
          if (id.includes('ztools-ui')) return 'ztools-ui'
          if (id.includes('/vue/') || id.includes('@vue/')) return 'vue'
          return 'vendor'
        }
      }
    }
  },
  server: {
    port: 5177,
    watch: {
      ignored: ['**/.vite-render/**', '**/dist/**', '**/dist.staging/**', '**/.git/**', '**/node_modules/**']
    }
  }
})
