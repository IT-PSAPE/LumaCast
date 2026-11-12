import { describe, expect, it, vi } from 'vitest';
import { createExportOperations } from '../../../../../apps/chord/renderer/store/export-operation';

function host() {
  let session = 1;
  const listeners = new Set<() => void>();
  return {
    api: {
      getDocumentSession: () => session,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    },
    changeDocument() { session += 1; for (const listener of [...listeners]) listener(); },
    listeners,
  };
}

describe('export operation state machine', () => {
  it('admits one running operation per document and rejects a second', () => {
    const { api } = host();
    const ops = createExportOperations(api);
    const first = ops.begin(new AbortController());
    expect(first).not.toBeNull();
    expect(ops.hasCurrent()).toBe(true);
    expect(ops.begin(new AbortController())).toBeNull();
    expect(ops.owns(first!)).toBe(true);
  });

  it('cancel aborts a running operation', () => {
    const ops = createExportOperations(host().api);
    const controller = new AbortController();
    ops.begin(controller);
    ops.cancel(controller);
    expect(controller.signal.aborted).toBe(true);
  });

  it('cancel is a no-op once sealed (close admitted)', () => {
    const ops = createExportOperations(host().api);
    const controller = new AbortController();
    const operation = ops.begin(controller)!;
    ops.seal(operation);
    ops.cancel(controller);
    expect(controller.signal.aborted).toBe(false);
    expect(operation.sealed).toBe(true);
  });

  it('cancel ignores a controller that does not own the active operation, and null', () => {
    const ops = createExportOperations(host().api);
    const owner = new AbortController();
    ops.begin(owner);
    const stranger = new AbortController();
    ops.cancel(stranger);
    ops.cancel(null);
    expect(stranger.signal.aborted).toBe(false);
    expect(owner.signal.aborted).toBe(false);
  });

  it('release frees the slot and stops watching the document', () => {
    const h = host();
    const ops = createExportOperations(h.api);
    const operation = ops.begin(new AbortController())!;
    expect(h.listeners.size).toBe(1);
    ops.release(operation);
    expect(h.listeners.size).toBe(0);
    expect(ops.hasCurrent()).toBe(false);
    expect(ops.begin(new AbortController())).not.toBeNull();
  });

  it('a document change aborts the operation and drops its ownership', () => {
    const h = host();
    const ops = createExportOperations(h.api);
    const controller = new AbortController();
    const operation = ops.begin(controller)!;
    h.changeDocument();
    expect(controller.signal.aborted).toBe(true);
    expect(ops.owns(operation)).toBe(false);
    expect(ops.hasCurrent()).toBe(false);
    expect(h.listeners.size).toBe(0);
  });

  it('a stale operation from another document is aborted by the next begin', () => {
    // A document switch without a subscriber callback (e.g. a stale reference).
    let session = 1;
    const ops = createExportOperations({ getDocumentSession: () => session, subscribe: () => () => {} });
    const stale = new AbortController();
    ops.begin(stale);
    session = 2;
    expect(ops.hasCurrent()).toBe(false);
    const abort = vi.spyOn(stale, 'abort');
    expect(ops.begin(new AbortController())).not.toBeNull();
    expect(abort).toHaveBeenCalled();
  });
});
