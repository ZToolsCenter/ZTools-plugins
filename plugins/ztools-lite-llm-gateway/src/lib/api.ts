import { createDevMockApi } from './devMock'
import type { GatewayApi } from './types'

const realApi: GatewayApi | undefined = (window as any)?.services?.gateway

export const isDevMock = !realApi
export const DEFAULT_GATEWAY_PORT = import.meta.env.DEV ? 8788 : 8787

let cached: GatewayApi | null = null

export function getApi(): GatewayApi {
  if (!cached) cached = realApi ?? createDevMockApi()
  return cached
}
