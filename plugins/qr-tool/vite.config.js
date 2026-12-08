import { copyFile, mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

const root = fileURLToPath(new URL('.', import.meta.url))
const outDir = path.join(root, 'dist')

/**
 * ZTools 只识别构建产物目录。plugin.json 与 logo.png 是插件清单与图标，
 * 需要随构建一起进入 dist/，否则打包后的插件无法被识别。
 * 同时校验 plugin.json 与 package.json 的版本保持一致。
 */
function ztoolsManifestPlugin() {
  return {
    name: 'qr-tool-manifest',
    apply: 'build',
    async closeBundle() {
      const manifest = JSON.parse(await readFile(path.join(root, 'plugin.json'), 'utf8'))
      const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))

      if (manifest.version !== pkg.version) {
        throw new Error(
          `plugin.json (${manifest.version}) 与 package.json (${pkg.version}) 版本不一致，请先同步版本号`,
        )
      }

      await mkdir(outDir, { recursive: true })
      await copyFile(path.join(root, 'plugin.json'), path.join(outDir, 'plugin.json'))
      await copyFile(path.join(root, 'logo.png'), path.join(outDir, 'logo.png'))
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [vue(), ztoolsManifestPlugin()],
  server: {
    host: '127.0.0.1',
    port: 15241,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 900,
  },
})
