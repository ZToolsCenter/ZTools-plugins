import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import fs from "node:fs";
import path from "node:path";

const VIRTUAL_WASM_ID = "virtual:zxing-wasm-base64";
const RESOLVED_VIRTUAL_WASM_ID = "\0" + VIRTUAL_WASM_ID;

/**
 * 将本地 zxing_reader.wasm 以 Base64 内联为虚拟模块，
 * 避免 Electron file:// 协议下 fetch('.wasm') 受限或访问外部 CDN，实现 100% 离线可用。
 */
function inlineZxingWasm(): Plugin {
  return {
    name: "inline-zxing-wasm",
    resolveId(id) {
      if (id === VIRTUAL_WASM_ID) {
        return RESOLVED_VIRTUAL_WASM_ID;
      }
      return null;
    },
    load(id) {
      if (id !== RESOLVED_VIRTUAL_WASM_ID) return null;
      const wasmPath = path.resolve(
        __dirname,
        "node_modules/zxing-wasm/dist/reader/zxing_reader.wasm"
      );
      const base64 = fs.readFileSync(wasmPath).toString("base64");
      return `export default ${JSON.stringify(base64)};`;
    }
  };
}

/**
 * 构建完成后自动将根目录的 plugin.json 复制到 dist/plugin.json，
 * 并移除 development 字段，确保 dist/ 为可直接打包/加载的完整 ZTools 插件目录。
 */
function copyPluginManifest(): Plugin {
  return {
    name: "copy-ztools-plugin-json",
    closeBundle() {
      const rootManifest = path.resolve(__dirname, "plugin.json");
      const distManifest = path.resolve(__dirname, "dist/plugin.json");
      if (!fs.existsSync(rootManifest)) return;

      const raw = JSON.parse(fs.readFileSync(rootManifest, "utf-8"));
      delete raw.development;
      fs.writeFileSync(distManifest, JSON.stringify(raw, null, 2) + "\n", "utf-8");
    }
  };
}

export default defineConfig({
  base: "./",
  plugins: [vue(), inlineZxingWasm(), copyPluginManifest()],
  build: {
    outDir: "dist",
    emptyOutDir: true
  }
});
