import { useRef, useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useFocusHandoff } from '../../../../packages/stream-studio/src/shared/use-focus-handoff';

afterEach(cleanup);

/** Mirrors the Controls dock: Record is replaced by a row with Stop, Stop becomes a disabled "Finalizing" button, then Record again. */
function Slot({ externalState }: { externalState?: 'idle' | 'recording' }) {
  const [state, setState] = useState<'idle' | 'recording' | 'finalizing'>('idle');
  const ref = useRef<HTMLDivElement>(null);
  const resolved = externalState ?? state;
  const handoff = useFocusHandoff(ref, resolved);
  return (
    <div>
      <div ref={ref} tabIndex={-1} data-testid="slot" {...handoff}>
        {resolved === 'idle' && <button type="button" onClick={() => setState('recording')}>Record</button>}
        {resolved === 'recording' && <button type="button" onClick={() => setState('finalizing')}>Stop</button>}
        {resolved === 'finalizing' && <button type="button" disabled>Finalizing</button>}
      </div>
      <button type="button" onClick={() => setState('idle')}>Done</button>
      <button type="button" onClick={() => setState('recording')}>Hotkey</button>
    </div>
  );
}

describe('useFocusHandoff', () => {
  it('moves focus to the replacement control after the user activates the focused one', () => {
    render(<Slot />);
    const record = screen.getByRole('button', { name: 'Record' });
    record.focus();
    fireEvent.click(record);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Stop' }));
  });

  it('parks focus on the slot while every control is disabled, then returns it to the next enabled control', () => {
    render(<Slot />);
    fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    const stop = screen.getByRole('button', { name: 'Stop' });
    stop.focus();
    fireEvent.click(stop);
    expect(document.activeElement).toBe(screen.getByTestId('slot'));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Record' }));
  });

  it('does not steal focus when the state changes without the user acting inside the slot', () => {
    render(<Slot />);
    const hotkey = screen.getByRole('button', { name: 'Hotkey' });
    hotkey.focus();
    fireEvent.click(hotkey);
    expect(document.activeElement).toBe(hotkey);
  });
});
