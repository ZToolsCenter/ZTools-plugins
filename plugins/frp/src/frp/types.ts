export type Protocol = 'tcp' | 'udp' | 'http' | 'https'
export type Status = 'stopped' | 'starting' | 'running' | 'error' | 'stopping'
interface WebOptions { subdomainHost?: string; httpPort?: number; httpsPort?: number; checkPath?: string; expectedStatus?: number }
export interface Tunnel extends WebOptions {
  id: string
  name: string
  type: Protocol
  serverAddr: string
  serverPort: number
  token: string
  localIP: string
  localPort: number
  remotePort: number
  domains: string
  domainMode?: 'custom' | 'subdomain'
  subdomain?: string
  subdomainHost?: string
}
export interface Server extends WebOptions { serverAddr: string; serverPort: number; token: string }
export interface Config { executable: string; tunnels: Tunnel[]; defaultServer?: Server; startupIds?: string[] }
export interface Runtime { status: Status; error: string; logs: string[]; alive?: boolean }
export interface Check { label: string; ok: boolean | null; detail: string; ms?: number }
export interface ImportPreview { server: Server; tunnels: Tunnel[]; warnings: string[]; file: string }
export interface FrpService {
  load(): Config
  save(config: Config): void
  start(id: string): Promise<void>
  stop(id: string): Promise<void>
  snapshot(): Record<string, Runtime>
  chooseExecutable(): string
  testServer(server: Server, executable: string): Promise<Check[]>
  testTunnel(id: string): Promise<Check[]>
  previewImport(executable?: string): ImportPreview | null
}
