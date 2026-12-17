import { describe, expect, it, vi } from 'vitest';
import { fitPreviewSize, observeDevicePixelRatio, previewRenderScale } from '../../../../packages/stream-studio/src/canvas/preview-layout';

describe('fitPreviewSize', () => {
  it('fits a 16:9 output to the available height when the work area is wide', () => {
    const fitted = fitPreviewSize(1200, 400, 1920, 1080);
    expect(fitted.width).toBeCloseTo(711.111, 3);
    expect(fitted.height).toBeCloseTo(400, 5);
    expect(fitted.width / fitted.height).toBeCloseTo(16 / 9, 5);
  });

  it('fits a 16:9 output to the available width when the work area is tall', () => {
    const fitted = fitPreviewSize(800, 700, 1920, 1080);
    expect(fitted.width).toBe(800);
    expect(fitted.height).toBeCloseTo(450, 5);
  });

  it('returns an empty size when any dimension is not positive and finite', () => {
    expect(fitPreviewSize(0, 400, 1920, 1080)).toEqual({ width: 0, height: 0 });
    expect(fitPreviewSize(Number.POSITIVE_INFINITY, 400, 1920, 1080)).toEqual({ width: 0, height: 0 });
  });
});

describe('previewRenderScale', () => {
  it('matches a typical 1080p Preview backing to its visible pixels', () => {
    expect(previewRenderScale({ width: 762, height: 428.625 }, { width: 1920, height: 1080 }, 1)).toBeCloseTo(0.396875, 6);
  });

  it('uses device pixels while keeping the output dimensions as an upper bound', () => {
    expect(previewRenderScale({ width: 762, height: 428.625 }, { width: 1920, height: 1080 }, 2)).toBeCloseTo(0.79375, 6);
    expect(previewRenderScale({ width: 1200, height: 675 }, { width: 1280, height: 720 }, 2)).toBe(1);
  });

  it('keeps a bounded preview at narrow display sizes and at the largest output', () => {
    expect(previewRenderScale({ width: 440, height: 247.5 }, { width: 1920, height: 1080 }, 1)).toBeCloseTo(440 / 1920, 6);
    expect(previewRenderScale({ width: 440, height: 247.5 }, { width: 7680, height: 4320 }, 1)).toBe(0.1);
  });

  it('falls back to output resolution until positive dimensions are available', () => {
    expect(previewRenderScale({ width: 0, height: 0 }, { width: 1920, height: 1080 }, 1)).toBe(1);
    expect(previewRenderScale({ width: 762, height: 428.625 }, { width: 1920, height: 1080 }, Number.NaN)).toBeCloseTo(0.396875, 6);
  });
});

describe('observeDevicePixelRatio', () => {
  it('re-arms a resolution query and ignores unchanged ratios', () => {
    const originalRatio = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
    const originalMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia');
    const queries: Array<{ listener: EventListener | null; addEventListener: ReturnType<typeof vi.fn>; removeEventListener: ReturnType<typeof vi.fn> }> = [];
    let ratio = 1;
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, get: () => ratio });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => {
        const record: typeof queries[number] = {
          listener: null,
          addEventListener: vi.fn((_type: string, callback: EventListener) => { record.listener = callback; }),
          removeEventListener: vi.fn((_type: string, callback: EventListener) => { if (record.listener === callback) record.listener = null; }),
        };
        queries.push(record);
        return record as unknown as MediaQueryList;
      }),
    });
    const onChange = vi.fn();
    const stop = observeDevicePixelRatio(onChange);

    try {
      expect(onChange).toHaveBeenCalledExactlyOnceWith(1);
      expect(queries).toHaveLength(1);
      ratio = 2;
      queries[0]!.listener?.(new Event('change'));
      expect(onChange).toHaveBeenNthCalledWith(2, 2);
      expect(queries).toHaveLength(2);
      window.dispatchEvent(new Event('resize'));
      expect(onChange).toHaveBeenCalledTimes(2);
      expect(queries).toHaveLength(3);
      stop();
      expect(queries[2]!.removeEventListener).toHaveBeenCalledOnce();
    } finally {
      stop();
      if (originalRatio) Object.defineProperty(window, 'devicePixelRatio', originalRatio);
      else Reflect.deleteProperty(window, 'devicePixelRatio');
      if (originalMatchMedia) Object.defineProperty(window, 'matchMedia', originalMatchMedia);
      else Reflect.deleteProperty(window, 'matchMedia');
    }
  });
});
