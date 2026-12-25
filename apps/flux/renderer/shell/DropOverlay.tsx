import { useEffect, useRef, useState } from 'react';
import { useSession } from '../state/context';
import { useStore } from '../state/store';

const holdsFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false;
const shootAt = (event: DragEvent) => (event.target instanceof Element ? event.target.closest<HTMLElement>('[data-shoot]') : null);

/** Photos dropped on a shoot join it; dropped anywhere else the library finds their shoot or makes one. */
export function DropOverlay() {
  const store = useStore();
  const session = useSession();
  const [over, setOver] = useState<'window' | 'shoot' | null>(null);
  const depth = useRef(0);
  const marked = useRef<HTMLElement | null>(null);
  useEffect(() => {
    function mark(row: HTMLElement | null) {
      if (marked.current === row) return;
      marked.current?.removeAttribute('data-over');
      row?.setAttribute('data-over', '');
      marked.current = row;
    }
    function end() {
      depth.current = 0;
      mark(null);
      setOver(null);
    }
    const listeners: Record<string, (event: DragEvent) => void> = {
      dragenter(event) {
        if (holdsFiles(event)) {
          event.preventDefault();
          depth.current += 1;
        }
      },
      dragover(event) {
        if (!holdsFiles(event)) return;
        event.preventDefault();
        const row = shootAt(event);
        mark(row);
        setOver(row ? 'shoot' : 'window');
      },
      dragleave() {
        depth.current -= 1;
        if (depth.current <= 0) end();
      },
      drop(event) {
        if (!holdsFiles(event)) return;
        event.preventDefault();
        const shoot = shootAt(event)?.dataset.shoot;
        const files = [...(event.dataTransfer?.files ?? [])];
        end();
        if (!store.get().importing) void session.importPaths(window.lumaflux.pathsForFiles(files), shoot);
      },
    };
    for (const [name, listener] of Object.entries(listeners)) window.addEventListener(name, listener as EventListener);
    window.addEventListener('blur', end);
    return () => {
      for (const [name, listener] of Object.entries(listeners)) window.removeEventListener(name, listener as EventListener);
      window.removeEventListener('blur', end);
    };
  }, [session, store]);
  if (over !== 'window') return null;
  const busy = store.get().importing;
  return (
    <div data-drop-message="" className="pointer-events-none fixed inset-0 z-9999 flex items-center justify-center bg-brand-soft-hover">
      <div aria-hidden="true" className="absolute inset-2 rounded-surface border-2 border-dashed border-brand" />
      <p role="status" className="rounded-container border border-primary bg-primary px-5 py-3 text-label-md">
        {busy ? 'Another import is still running' : 'Release to import'}
      </p>
    </div>
  );
}
