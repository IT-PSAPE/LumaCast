import { useCallback, useEffect, useRef } from 'react';

export interface GestureKeys {
  shift: boolean;
  alt: boolean;
  /** Ctrl, or Command on a Mac where Ctrl with a click opens the context menu. */
  primary: boolean;
}

export interface ClientPoint {
  clientX: number;
  clientY: number;
}

interface GestureListener {
  /** Before each pointer step, so the gesture can go back to its origin first. */
  onMove?: () => void;
  /** Held keys changed. `restingAt` is where the pointer is when no pointer step reports the change. */
  onKeys: (keys: GestureKeys, restingAt: ClientPoint | null) => void;
  onCancel: () => void;
}

type PressEvent = MouseEvent | TouchEvent;

const MODIFIER_KEYS = ['Shift', 'Alt', 'Control', 'Meta'];

export function readGestureKeys(event?: Pick<MouseEvent, 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey'>): GestureKeys {
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  return { shift: event?.shiftKey ?? false, alt: event?.altKey ?? false, primary: (mac ? event?.metaKey : event?.ctrlKey) ?? false };
}

/** Follows the modifier keys through one drag, also while the pointer rests, and Escape to cancel it. */
export function useSceneStageGestureKeys(listener: GestureListener) {
  const listenerRef = useRef(listener);
  listenerRef.current = listener;
  const stopRef = useRef<(() => void) | null>(null);

  const stopGestureKeys = useCallback(() => {
    stopRef.current?.();
    stopRef.current = null;
  }, []);
  useEffect(() => stopGestureKeys, [stopGestureKeys]);

  const startGestureKeys = useCallback((start?: PressEvent) => {
    stopGestureKeys();
    let keys = readGestureKeys(start);
    let point: ClientPoint | null = start && 'clientX' in start ? { clientX: start.clientX, clientY: start.clientY } : null;

    function update(event: KeyboardEvent | MouseEvent, restingAt: ClientPoint | null) {
      const next = readGestureKeys(event);
      if (next.shift === keys.shift && next.alt === keys.alt && next.primary === keys.primary) return;
      keys = next;
      listenerRef.current.onKeys(keys, restingAt);
    }
    function onKey(event: KeyboardEvent) {
      if (event.type === 'keydown' && event.key === 'Escape') {
        // Escape belongs to the drag, so it must not also clear the selection.
        event.preventDefault();
        event.stopPropagation();
        listenerRef.current.onCancel();
      } else if (MODIFIER_KEYS.includes(event.key)) {
        // Alt on its own would move the focus to the window's menu.
        if (event.key === 'Alt') event.preventDefault();
        update(event, point);
      }
    }
    function onMove(event: MouseEvent) {
      point = { clientX: event.clientX, clientY: event.clientY };
      update(event, null);
      listenerRef.current.onMove?.();
    }

    // Capture runs before Konva's own window listeners.
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    window.addEventListener('mousemove', onMove, true);
    stopRef.current = () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
      window.removeEventListener('mousemove', onMove, true);
    };
  }, [stopGestureKeys]);

  return { startGestureKeys, stopGestureKeys };
}
