/// <reference types="vite/client" />
/// <reference types="@ztools-center/ztools-api-types" />

import type { DriveBridge } from './drive'

declare global {
  interface Window {
    ossDrive?: DriveBridge
  }
}

export {}
