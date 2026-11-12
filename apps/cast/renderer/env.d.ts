/// <reference types="vite/client" />
import type { CastApi } from './runtime/cast-gateway';

declare global {
  interface LocalFontData {
    family: string;
    fullName: string;
    postscriptName: string;
    style: string;
  }

  interface Window {
    // Read only through runtime/cast-gateway.ts (ESLint-enforced). The recovery and reload
    // bridge is cast-local and absent outside Electron (browser preview).
    castApi: CastApi;
    queryLocalFonts?: () => Promise<LocalFontData[]>;
  }
}

export {};
