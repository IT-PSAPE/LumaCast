import { useEffect, useRef, useState } from 'react';

/** Covers the window while files are held over it. The preload script takes the files themselves. */
export function DropOverlay({ busy }: { busy: boolean }) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);

  useEffect(() => {
    const holdsFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files');
    function enter(event: DragEvent) {
      if (!holdsFiles(event)) return;
      event.preventDefault();
      depth.current += 1;
      setOver(true);
    }
    function move(event: DragEvent) {
      if (!holdsFiles(event)) return;
      event.preventDefault();
    }
    function end() { depth.current = 0; setOver(false); }
    function leave() { depth.current -= 1; if (depth.current <= 0) end(); }
    function drop(event: DragEvent) {
      if (holdsFiles(event)) event.preventDefault();
      end();
    }
    const listeners = { dragenter: enter, dragover: move, dragleave: leave, drop } as const;
    for (const [name, listener] of Object.entries(listeners)) window.addEventListener(name, listener as EventListener);
    window.addEventListener('blur', end);
    return () => {
      for (const [name, listener] of Object.entries(listeners)) window.removeEventListener(name, listener as EventListener);
      window.removeEventListener('blur', end);
    };
  }, []);

  return over ? <div className="pointer-events-none fixed inset-0 z-9999 flex items-center justify-center bg-overlay-scrim">
    <div aria-hidden="true" className="absolute inset-2 rounded-surface border-2 border-dashed border-brand" />
    <p role="status" className="rounded-container border border-primary bg-primary px-5 py-3 text-label-md">{busy ? 'Add files after this export' : 'Release to add files'}</p>
  </div> : null;
}
