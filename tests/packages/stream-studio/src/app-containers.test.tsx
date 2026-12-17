import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { monitorPreviewAvailableSize } from '../../../../packages/stream-studio/src/application/monitor-stage';
import { useProviderOperations } from '../../../../packages/stream-studio/src/application/use-provider-operations';
import { WorkbenchProvider, useWorkbenchContext, type WorkbenchContextValue } from '../../../../packages/stream-studio/src/application/workbench-context';

afterEach(cleanup);

describe('monitorPreviewAvailableSize', () => {
  it('subtracts stage padding and label height, halving width in studio mode', () => {
    expect(monitorPreviewAvailableSize({ clientWidth: 1000, clientHeight: 500 }, false)).toEqual({ width: 964, height: 456 });
    expect(monitorPreviewAvailableSize({ clientWidth: 1000, clientHeight: 500 }, true)).toEqual({ width: 482, height: 456 });
  });
});

describe('useProviderOperations', () => {
  it('counts operations, releases each exactly once, and reads live state', () => {
    const { result } = renderHook(() => useProviderOperations());
    expect(result.current.hasOperations()).toBe(false);
    let endA!: () => void;
    let endB!: () => void;
    act(() => { endA = result.current.begin(); endB = result.current.begin(); });
    expect(result.current.count).toBe(2);
    expect(result.current.hasOperations()).toBe(true);
    act(() => { endA(); endA(); });
    expect(result.current.count).toBe(1);
    act(() => endB());
    expect(result.current.count).toBe(0);
    expect(result.current.hasOperations()).toBe(false);
  });
});

describe('WorkbenchProvider', () => {
  function Probe() {
    const { working, platform } = useWorkbenchContext();
    return <span>{`${platform}:${working}`}</span>;
  }

  it('supplies the shared workbench value to descendants', () => {
    const value = { platform: 'darwin', working: true } as unknown as WorkbenchContextValue;
    render(<WorkbenchProvider value={value}><Probe /></WorkbenchProvider>);
    expect(screen.getByText('darwin:true')).toBeInTheDocument();
  });

  it('throws a clear error when used outside a provider', () => {
    const error = console.error;
    console.error = () => undefined;
    try {
      expect(() => render(<Probe />)).toThrow('useWorkbenchContext must be used inside a WorkbenchProvider.');
    } finally {
      console.error = error;
    }
  });
});
