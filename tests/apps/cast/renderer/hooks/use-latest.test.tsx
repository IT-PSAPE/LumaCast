import { describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useLatest } from '../../../../../apps/cast/renderer/hooks/use-latest';

describe('useLatest', () => {
  it('keeps one stable ref that always holds the newest value', () => {
    const { result, rerender } = renderHook(({ value }) => useLatest(value), { initialProps: { value: 1 } });
    const ref = result.current;
    expect(ref.current).toBe(1);
    rerender({ value: 2 });
    expect(result.current).toBe(ref);
    expect(ref.current).toBe(2);
  });
});
