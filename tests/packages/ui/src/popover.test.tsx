import { afterEach, describe, expect, it, vi } from 'vitest';
import { useRef, useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Popover } from '@lumacast/ui';
import { overlayRoot, overlayStackStore, WithOverlayStack } from './test-overlay-stack';

function Fixture({ onClose, placement }: { onClose: () => void; placement?: 'bottom' | 'top-start' }) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [, forceAnchor] = useState(0);
  return (
    <WithOverlayStack>
      <div>
        <button type="button" ref={(node) => { triggerRef.current = node; forceAnchor(1); }}>Trigger</button>
        <button type="button">Elsewhere</button>
        {/* Stands in for a nested menu surface portalled by another overlay. */}
        <div data-context-menu-owned="true"><button type="button">Submenu item</button></div>
        <Popover.Root anchor={triggerRef.current} open onOpenChange={(next) => { if (!next) onClose(); }}>
          <Popover.Content placement={placement} className="w-56">
            <button type="button">Inside</button>
          </Popover.Content>
        </Popover.Root>
      </div>
    </WithOverlayStack>
  );
}

// Base UI treats a mouse dismissal as "intentional": it only counts once the
// press has both started and finished outside the popup.
function press(target: Element) {
  fireEvent.pointerDown(target);
  fireEvent.mouseDown(target);
  fireEvent.pointerUp(target);
  fireEvent.mouseUp(target);
  fireEvent.click(target);
}

afterEach(() => {
  cleanup();
  overlayStackStore.reset();
});

describe('Popover', () => {
  it('renders its surface into the overlay root, tagged as popover content', async () => {
    render(<Fixture onClose={() => {}} />);

    const popup = await waitFor(() => {
      const found = overlayRoot().querySelector('[data-popover-content="true"]');
      if (!found) throw new Error('popover not mounted');
      return found as HTMLElement;
    });

    expect(popup.className).toContain('w-56');
    expect(popup.className).toContain('pointer-events-auto');
    expect(popup.className).toContain('rounded-surface');
    expect(popup.className).toContain('border-primary');
    expect(screen.getByRole('button', { name: 'Inside' })).toBeTruthy();
    expect(overlayStackStore.entries).toHaveLength(1);
  });

  it('uses a Base UI trigger with menu state reflected in ARIA', async () => {
    function TriggerFixture() {
      return (
        <Popover.Root>
          <Popover.Trigger render={<button type="button">Trigger</button>} />
          <Popover.Content><button type="button">Inside</button></Popover.Content>
        </Popover.Root>
      );
    }
    render(<TriggerFixture />);
    const trigger = screen.getByRole('button', { name: 'Trigger' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger);
    await waitFor(() => expect(trigger.getAttribute('aria-expanded')).toBe('true'));
    expect(trigger.getAttribute('aria-controls')).toBeTruthy();
  });

  it('maps a compound placement onto Base UI side and align', async () => {
    render(<Fixture onClose={() => {}} placement="top-start" />);

    const popup = await waitFor(() => {
      const found = overlayRoot().querySelector<HTMLElement>('[data-popover-content="true"]');
      if (!found) throw new Error('popover not mounted');
      return found;
    });

    expect(popup.dataset.side).toBe('top');
    expect(popup.dataset.align).toBe('start');
    expect(popup.dataset.popoverPlacement).toBe('top-start');
  });

  it('closes on Escape', async () => {
    const onClose = vi.fn();
    render(<Fixture onClose={onClose} />);
    await waitFor(() => expect(overlayRoot().querySelector('[data-popover-content="true"]')).not.toBeNull());

    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('ignores presses on its own anchor and inside other popover surfaces', async () => {
    const onClose = vi.fn();
    render(<Fixture onClose={onClose} />);
    await waitFor(() => expect(overlayRoot().querySelector('[data-popover-content="true"]')).not.toBeNull());

    // The anchor toggles the popover itself; dismissing here would close and
    // immediately reopen it.
    press(screen.getByRole('button', { name: 'Trigger' }));

    // A press inside a sibling menu surface must not tear this one down before
    // the click reaches the item.
    press(screen.getByRole('button', { name: 'Submenu item' }));

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onClose).not.toHaveBeenCalled();

    press(screen.getByRole('button', { name: 'Elsewhere' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
