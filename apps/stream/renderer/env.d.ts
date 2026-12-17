/// <reference types="vite/client" />

import type { StreamAPI } from '@lumacast/stream-model';

declare global {
  interface Window {
    streamApi: StreamAPI;
  }
}

export {};
