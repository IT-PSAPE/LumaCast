import { useCallback, useState } from 'react';

/** The NDI sender name this computer uses. */
export const NDI_NAME_STORAGE_KEY = 'lumacast.stream.ndi-sender-name';

/** A short text remembered per computer, for example the NDI sender name. */
export function useRememberedText(storageKey: string, fallback: string): [string, (next: string) => void] {
  const [value, setValue] = useState(() => {
    try { return window.localStorage.getItem(storageKey) ?? fallback; } catch { return fallback; }
  });
  const update = useCallback((next: string) => {
    setValue(next);
    try { window.localStorage.setItem(storageKey, next); } catch { /* Remembering is a convenience. */ }
  }, [storageKey]);
  return [value, update];
}
