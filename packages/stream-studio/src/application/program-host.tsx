import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * The one DOM element the Program canvas lives in for as long as the studio provider is mounted. A monitor moves it
 * into its own slot while it is shown; otherwise it rests in an off-screen container. The canvas itself is never
 * unmounted or re-created, so recording, streaming, NDI and replay keep reading the same element across any screen
 * change.
 */
export interface ProgramHost {
  /** Stable element that holds the Program canvas. */
  readonly element: HTMLDivElement;
  /** Ref callback for the off-screen container the element rests in. */
  readonly parkingRef: (container: HTMLElement | null) => void;
  /** Moves the element into `slot`. The returned function gives it back to the monitor that showed it before, or parks it. */
  attach: (slot: HTMLElement) => () => void;
}

export function useProgramHost(): ProgramHost {
  const [state] = useState(() => {
    const element = document.createElement('div');
    element.className = 'program-host';
    let parking: HTMLElement | null = null;
    let slots: HTMLElement[] = [];
    return {
      element,
      parkingRef: (container: HTMLElement | null) => {
        parking = container;
        // Only adopt the element when no monitor holds it.
        if (container && !element.parentElement) container.appendChild(element);
      },
      attach: (slot: HTMLElement) => {
        slots.push(slot);
        slot.appendChild(element);
        return () => {
          slots = slots.filter((candidate) => candidate !== slot);
          if (element.parentElement === slot) (slots.at(-1) ?? parking)?.appendChild(element);
        };
      },
    } satisfies ProgramHost;
  });
  return state;
}

/** Renders `children` (the Program composition) into the host element. */
export function ProgramHostPortal({ host, children }: { host: ProgramHost; children: ReactNode }) {
  return createPortal(children, host.element);
}

/** A slot where a Program monitor shows the host. Render it empty: React never owns its children. */
export function ProgramSlot({ host, className }: { host: ProgramHost; className?: string }) {
  const slotRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => host.attach(slotRef.current!), [host]);
  return <div ref={slotRef} className={className ? `program-slot ${className}` : 'program-slot'} />;
}
