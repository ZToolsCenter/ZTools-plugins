import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite'
import { ElementPlusResolver } from 'unplugin-vue-components/resolvers'

export default defineConfig({
  plugins: [
    vue(),
    AutoImport({ imports: ['vue'], resolvers: [ElementPlusResolver()] }),
    Components({ resolvers: [ElementPlusResolver()] })
  ],
  base: './',
  build: {
    // esbuild transform 对 >1MB 输入走临时文件会被本机安全软件拦截（Access is denied），
    // 故跳过 esbuild 转译改用纯 JS terser 压缩，单 chunk 打包避免分包循环引用导致运行时 TDZ
    target: 'esnext',
    minify: 'terser',
    terserOptions: {
      format: { comments: false }
    }
  }
})
