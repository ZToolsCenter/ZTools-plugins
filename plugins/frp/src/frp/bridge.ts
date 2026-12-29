import type { FrpService } from './types'

// A browser preview is intentionally read-only: never simulate a running tunnel.
export const isHost = typeof window.services?.frp !== 'undefined'
const unavailable = () => { throw new Error('请在 ZTools 中打开插件以保存配置和运行 frpc') }
export const frp: FrpService = isHost ? window.services.frp : {
  load: () => ({ executable: '', tunnels: [] }),
  save: unavailable, start: async () => unavailable(), stop: async () => unavailable(),
  snapshot: () => ({}), chooseExecutable: unavailable, testServer: async () => unavailable(), testTunnel: async () => unavailable(), previewImport: unavailable
}
