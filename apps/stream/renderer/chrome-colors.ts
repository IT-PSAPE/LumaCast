/**
 * Resolves UI-chrome colours from the shared CSS design tokens for canvas
 * drawing, where `var(--token)` cannot be used directly. The token is resolved
 * through a probe element so `color-mix()` / theme overrides come back as a
 * concrete colour; when resolution is unavailable (no DOM, token missing) the
 * fallback is used.
 */
export function resolveCssColor(token: string, fallback: string, doc: Document | undefined = typeof document === 'undefined' ? undefined : document): string {
  if (!doc?.documentElement || typeof getComputedStyle !== 'function') return fallback;
  const probe = doc.createElement('span');
  probe.style.color = `var(${token}, ${fallback})`;
  probe.style.display = 'none';
  doc.documentElement.appendChild(probe);
  try {
    const resolved = getComputedStyle(probe).color.trim();
    // An engine that cannot resolve var() hands the declaration back unchanged.
    return resolved && !resolved.startsWith('var(') ? resolved : fallback;
  } catch {
    return fallback;
  } finally {
    probe.remove();
  }
}

export interface MultiviewColors {
  preview: string;
  program: string;
  neutral: string;
  placeholder: string;
}

/** Fallbacks match the dark theme values the multiview used before tokens. */
export const MULTIVIEW_COLOR_FALLBACKS: MultiviewColors = {
  preview: '#78adfb',
  program: '#f06467',
  neutral: '#3a4049',
  placeholder: '#1b1d22',
};

/** Tally contract: program = red (on air), preview = green. */
export function readMultiviewColors(doc?: Document): MultiviewColors {
  return {
    preview: resolveCssColor('--color-success', MULTIVIEW_COLOR_FALLBACKS.preview, doc),
    program: resolveCssColor('--color-error', MULTIVIEW_COLOR_FALLBACKS.program, doc),
    neutral: resolveCssColor('--border-color-primary', MULTIVIEW_COLOR_FALLBACKS.neutral, doc),
    placeholder: resolveCssColor('--background-color-secondary', MULTIVIEW_COLOR_FALLBACKS.placeholder, doc),
  };
}
