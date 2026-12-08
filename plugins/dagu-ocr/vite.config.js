import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const pluginRoot = fileURLToPath(new URL('.', import.meta.url));

// 开发专用:预抓帧交接通道。开发模式下主页面(http://127.0.0.1:5173)与覆盖层子窗口
// (file://…/dist/overlay.html)的 localStorage 按 origin 隔离,主页面写入的预抓帧
// 覆盖层永远读不到,只能干等 3 秒再自行采集(走查表现为按 F1 后约 2 秒才开始截图)。
// 主页面把帧 POST 进这个内存通道,覆盖层 GET 轮询取走(取走即删);
// 正式版(主页面与覆盖层同为 file:// 同 origin)仍走 localStorage,不受影响。
function primeFrameChannel() {
  const frames = new Map();
  const TIDY_MS = 30000;
  const tidy = () => {
    const now = Date.now();
    for (const [key, entry] of frames) {
      if (now - entry.at > TIDY_MS) frames.delete(key);
    }
  };
  const corsHeaders = { 'Access-Control-Allow-Origin': '*' };
  return {
    name: 'dagu-prime-frame-channel',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const match = req.url?.match(/^\/@dagu-prime\/([A-Za-z0-9._~%-]+)$/);
        if (!match) return next();
        tidy();
        const key = decodeURIComponent(match[1]);
        // fetch 用不带自定义头的简单请求,避免 file:// 页面的 CORS 预检。
        if (req.method === 'POST') {
          let body = '';
          req.on('data', (chunk) => {
            body += chunk;
          });
          req.on('end', () => {
            try {
              const parsed = JSON.parse(body);
              if (!parsed || typeof parsed !== 'object') throw new Error('bad payload');
            } catch {
              res.writeHead(400, corsHeaders);
              res.end();
              return;
            }
            frames.set(key, { body, at: Date.now() });
            res.writeHead(204, corsHeaders);
            res.end();
          });
          return;
        }
        if (req.method === 'GET') {
          const entry = frames.get(key);
          if (!entry) {
            res.writeHead(404, corsHeaders);
            res.end();
            return;
          }
          frames.delete(key);
          res.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/json' });
          res.end(entry.body);
          return;
        }
        res.writeHead(405, corsHeaders);
        res.end();
      });
    },
  };
}

export default defineConfig({
  root: pluginRoot,
  plugins: [vue(), primeFrameChannel()],
  css: {
    lightningcss: {
      errorRecovery: true,
    },
  },
  base: './',
  // 宿主的开发入口是 http://127.0.0.1:5173/index.html（见 plugin.json 的 development.main）。
  // 不指定 host 时 vite 监听 localhost，Node 17+ 在 Windows 上把它解析成 IPv6 的 ::1，
  // 宿主连 127.0.0.1 会被拒绝，页面空白。
  server: {
    host: '127.0.0.1',
  },
  build: {
    outDir: 'dist',
    rollupOptions: {
      input: {
        index: resolve(pluginRoot, 'index.html'),
        overlay: resolve(pluginRoot, 'overlay.html'),
        pin: resolve(pluginRoot, 'pin.html'),
      },
    },
  },
});
