/// <reference types="vite/client" />

import type { MiRemoteBridge } from "../shared/types"

declare global {
  interface Window { miremote?: MiRemoteBridge }
}

export {}
