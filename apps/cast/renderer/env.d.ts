/// <reference types="vite/client" />
import type { MainApi } from '@lumacast/protocol';
import type { CastRecoveryApi } from './types/recovery';

declare global {
  interface LocalFontData {
    family: string;
    fullName: string;
    postscriptName: string;
    style: string;
  }

  interface Window {
    // The recovery bridge is cast-local and absent outside Electron (browser preview).
    castApi: MainApi & Partial<CastRecoveryApi>;
    queryLocalFonts?: () => Promise<LocalFontData[]>;
  }
}

export {};
