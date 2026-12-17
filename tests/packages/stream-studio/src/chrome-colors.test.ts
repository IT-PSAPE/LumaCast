import { afterEach, describe, expect, it, vi } from 'vitest';
import { MULTIVIEW_COLOR_FALLBACKS, readMultiviewColors, resolveCssColor } from '../../../../packages/stream-studio/src/shared/chrome-colors';

afterEach(() => vi.restoreAllMocks());

describe('resolveCssColor', () => {
  it('returns the fallback when the DOM cannot resolve the token', () => {
    expect(resolveCssColor('--missing', '#123456')).toBe('#123456');
    expect(document.documentElement.querySelector('span')).toBeNull();
  });

  it('returns the computed colour of a probe element and removes the probe', () => {
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ color: ' rgb(1, 2, 3) ' } as CSSStyleDeclaration);
    expect(resolveCssColor('--color-error', '#fff')).toBe('rgb(1, 2, 3)');
    expect(document.documentElement.querySelector('span')).toBeNull();
  });

  it('falls back when the style read throws', () => {
    vi.spyOn(window, 'getComputedStyle').mockImplementation(() => { throw new Error('detached'); });
    expect(resolveCssColor('--color-error', '#abc')).toBe('#abc');
  });
});

describe('readMultiviewColors', () => {
  it('maps program to the success token, preview to the warning token and falls back per colour', () => {
    expect(readMultiviewColors()).toEqual(MULTIVIEW_COLOR_FALLBACKS);
    const tokens: string[] = [];
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
      const probe = (element as HTMLElement).style.color;
      tokens.push(probe.match(/var\((--[\w-]+)/)?.[1] ?? '');
      return { color: 'rgb(9, 9, 9)' } as CSSStyleDeclaration;
    });
    readMultiviewColors();
    expect(tokens).toEqual(['--color-warning', '--color-success', '--border-color-primary', '--background-color-secondary']);
  });
});
