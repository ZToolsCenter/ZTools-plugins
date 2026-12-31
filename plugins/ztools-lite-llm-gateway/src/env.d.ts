/// <reference types="vite/client" />
/// <reference types="@ztools-center/ztools-api-types" />

import type { GatewayApi } from './lib/types'

declare global {
  interface Window {
    services?: {
      gateway?: GatewayApi
    }
  }
}

export {}
