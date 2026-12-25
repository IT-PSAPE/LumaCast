import { readRatio } from '../stage/crop-frame';

/** What the window looks like, kept between launches. */
export interface Prefs {
  shoots: boolean;
  /** The rail in Edit. */
  photos: boolean;
  inspector: boolean;
  shootsWidth: number;
  railHeight: number;
  tileSize: number;
  /** P and X go on to the next photo. */
  advance: boolean;
  /** Crop ratios someone made, as "width:height". */
  ratios: readonly string[];
}

export const limits = {
  shootsWidth: { min: 160, max: 320, fallback: 200 },
  railHeight: { min: 72, max: 240, fallback: 112 },
  tileSize: { min: 96, max: 320, fallback: 176 },
} as const;
const KEY = 'lumaflux.window';

export const defaultPrefs: Prefs = {
  shoots: true, photos: true, inspector: true, advance: true, ratios: [],
  shootsWidth: limits.shootsWidth.fallback, railHeight: limits.railHeight.fallback, tileSize: limits.tileSize.fallback,
};

export function within(key: keyof typeof limits, value: number): number {
  return Math.max(limits[key].min, Math.min(limits[key].max, value));
}

export function readPrefs(): Prefs {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
    // A value of another type is from another version; the default stands in for it.
    return Object.fromEntries(Object.entries(defaultPrefs).map(([key, value]) => {
      const kept = saved[key];
      if (Array.isArray(value)) return [key, Array.isArray(kept) ? kept.filter((one) => typeof one === 'string' && readRatio(...(one.split(':') as [string, string])) === one) : value];
      if (typeof kept !== typeof value) return [key, value];
      return [key, key in limits ? within(key as keyof typeof limits, kept as number) : kept];
    })) as unknown as Prefs;
  } catch {
    return defaultPrefs;
  }
}

export function savePrefs(prefs: Prefs): void {
  try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* A full or blocked storage only costs the layout. */ }
}
