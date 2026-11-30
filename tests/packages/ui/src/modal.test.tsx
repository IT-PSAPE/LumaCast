import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, Modal, OverlayStackProvider, Select, useConfirm } from '@lumacast/ui';

afterEach(() => {
  cleanup();
  document.getElementById('overlay-root')?.remove();
});

function openSelect(trigger: HTMLElement) {
  fireEvent.pointerDown(trigger, { button: 0, pointerType: 'mouse' });
  fireEvent.mouseDown(trigger, { button: 0 });
  fireEvent.pointerUp(trigger, { button: 0, pointerType: 'mouse' });
  fireEvent.mouseUp(trigger, { button: 0 });
  fireEvent.click(trigger, { button: 0 });
}

describe('Modal overlay container', () => {
  it('portals into #overlay-root, not body', () => {
    render(
      <OverlayStackProvider>
        <Modal open onClose={() => undefined}>
          <Modal.Header>
            <div>
              <Modal.Title>Settings</Modal.Title>
              <Modal.Description>Configure your workspace.</Modal.Description>
            </div>
          </Modal.Header>
          content
        </Modal>
      </OverlayStackProvider>,
    );
    const root = document.getElementById('overlay-root');
    expect(root).not.toBeNull();
    expect(root).toContainElement(screen.getByRole('dialog', {
      name: 'Settings', description: 'Configure your workspace.',
    }));
  });

  it('keeps a Select popup inside a Modal reachable to assistive tech', async () => {
    render(
      <OverlayStackProvider>
        <Modal open onClose={() => undefined} ><Modal.Header><Modal.Title>Settings</Modal.Title></Modal.Header>
          <Select
            value="a"
            onValueChange={() => undefined}
            aria-label="Choice"
          >
            <Select.Option value="a">Alpha</Select.Option>
            <Select.Option value="b">Beta</Select.Option>
          </Select>
        </Modal>
      </OverlayStackProvider>,
    );
    openSelect(screen.getByRole('combobox', { name: 'Choice' }));
    const options = await screen.findAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(expect.arrayContaining(['Alpha', 'Beta']));
    // The overlay root must not have been hidden by the dialog.
    expect(document.getElementById('overlay-root')).not.toHaveAttribute('aria-hidden', 'true');
  });
});

describe('ConfirmDialog', () => {
  function Trigger({ onResult }: { onResult: (v: boolean) => void }) {
    const confirm = useConfirm();
    return (
      <button type="button" onClick={() => void confirm({ title: 'Delete it?', confirmLabel: 'Delete' }).then(onResult)}>
        ask
      </button>
    );
  }

  it('exposes role="alertdialog" and resolves with the chosen answer', async () => {
    const results: boolean[] = [];
    render(
      <OverlayStackProvider>
        <ConfirmProvider>
          <Trigger onResult={(v) => results.push(v)} />
        </ConfirmProvider>
      </OverlayStackProvider>,
    );
    fireEvent.click(screen.getByText('ask'));
    expect(await screen.findByRole('alertdialog', { name: 'Delete it?' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await vi_waitFor(() => expect(results).toEqual([true]));
  });

  it('renders details and keeps the dialog open with an error when confirmation fails', async () => {
    const action = vi.fn().mockRejectedValue(new Error('private failure'));
    function Trigger() {
      const confirm = useConfirm();
      return <button type="button" onClick={() => void confirm({ title: 'Delete it?', details: <p>Related item</p>, onConfirm: action })}>ask</button>;
    }
    render(
      <OverlayStackProvider>
        <ConfirmProvider>
          <Trigger />
        </ConfirmProvider>
      </OverlayStackProvider>,
    );
    fireEvent.click(screen.getByText('ask'));
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete it?' });
    expect(screen.getByText('Related item')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not complete this action. Try again.');
    expect(dialog).toBeInTheDocument();
    expect(action).toHaveBeenCalledOnce();
  });

  it('disables dismissal while the confirmation action is pending', async () => {
    let finish: (() => void) | undefined;
    const action = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const result = vi.fn();
    function PendingTrigger() {
      const confirm = useConfirm();
      return <button type="button" onClick={() => void confirm({ title: 'Save?', onConfirm: action }).then(result)}>ask</button>;
    }
    render(<OverlayStackProvider><ConfirmProvider><PendingTrigger /></ConfirmProvider></OverlayStackProvider>);
    fireEvent.click(screen.getByText('ask'));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Close dialog' })).toBeDisabled();
    finish?.();
    await vi_waitFor(() => expect(result).toHaveBeenCalledWith(true));
  });
});

async function vi_waitFor(assertion: () => void) {
  const { waitFor } = await import('@testing-library/react');
  await waitFor(assertion);
}

describe('Modal', () => {
  it('renders nothing while closed', () => {
    render(
      <Modal open={false} onClose={vi.fn()} ><Modal.Header><Modal.Title>Cues</Modal.Title></Modal.Header>
        <p>body</p>
      </Modal>,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('exposes the app class names the stylesheet targets', () => {
    render(
      <Modal open onClose={vi.fn()} ><Modal.Header><Modal.Title>Cues</Modal.Title></Modal.Header>
        <p>body</p>
      </Modal>,
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveClass('modal');
    // The backdrop is rendered by the dialog portal, not as a wrapper the popup
    // controls, so assert the class exists somewhere in the portal rather than
    // pinning it to a private placement.
    expect(document.getElementById('overlay-root')?.querySelector('.modal-backdrop')).not.toBeNull();
    expect(dialog.querySelector('.modal-heading')).not.toBeNull();
  });

  it('labels the dialog with its title and gives the close control an accessible name', () => {
    render(
      <Modal open onClose={vi.fn()} ><Modal.Header><Modal.Title>Cues</Modal.Title></Modal.Header>
        <p>body</p>
      </Modal>,
    );
    expect(screen.getByRole('dialog', { name: 'Cues' })).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Close dialog' })).toBeEnabled();
  });

  it('hides the close glyph from assistive tech while the button keeps its label', () => {
    render(
      <Modal open onClose={vi.fn()} ><Modal.Header><Modal.Title>Cues</Modal.Title></Modal.Header>
        <p>body</p>
      </Modal>,
    );
    const close = screen.getByRole('button', { name: 'Close dialog' });
    expect(close.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('closes when the close control is clicked', () => {
    const onClose = vi.fn();
    render(
      <Modal open onClose={onClose} ><Modal.Header><Modal.Title>Cues</Modal.Title></Modal.Header>
        <p>body</p>
      </Modal>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape from inside the dialog', () => {
    const onClose = vi.fn();
    render(
      <Modal open onClose={onClose} ><Modal.Header><Modal.Title>Cues</Modal.Title></Modal.Header>
        <p>body</p>
      </Modal>,
    );
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not hardcode a z-index on the popup or backdrop; the overlay stack owns stacking', () => {
    render(
      <Modal open onClose={vi.fn()} ><Modal.Header><Modal.Title>Cues</Modal.Title></Modal.Header>
        <p>body</p>
      </Modal>,
    );
    const root = document.getElementById('overlay-root');
    expect(screen.getByRole('dialog').className).not.toMatch(/\bz-(50|51)\b/);
    expect(root?.querySelector('.modal-backdrop')?.className ?? '').not.toMatch(/\bz-(50|51)\b/);
  });

  it('renders children inside the popup', () => {
    render(
      <Modal open onClose={vi.fn()} ><Modal.Header><Modal.Title>Cues</Modal.Title></Modal.Header>
        <p>body copy</p>
      </Modal>,
    );
    expect(screen.getByText('body copy')).not.toBeNull();
  });
});

describe('Modal composition and placement', () => {
  it('allows a visually hidden title without a header or close button', () => {
    render(
      <OverlayStackProvider>
        <Modal open onClose={() => undefined} ><Modal.Title className="sr-only">Command palette</Modal.Title>
          <input aria-label="Search commands" />
        </Modal>
      </OverlayStackProvider>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Command palette' });
    expect(dialog.querySelector('.modal-heading')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Command palette' })).toHaveClass('sr-only');
    expect(screen.queryByRole('button', { name: 'Close dialog' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Search commands' })).toBeTruthy();
  });

  it('hideHeader still closes on Escape', () => {
    const onClose = vi.fn();
    render(
      <OverlayStackProvider>
        <Modal open onClose={onClose} ><Modal.Title className="sr-only">Palette</Modal.Title>
          <input aria-label="q" />
        </Modal>
      </OverlayStackProvider>,
    );
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it("placement='top' pins the popup to the top; default stays centred", () => {
    const { rerender } = render(
      <OverlayStackProvider><Modal open onClose={() => undefined} placement="top"><Modal.Title className="sr-only">A</Modal.Title>x</Modal></OverlayStackProvider>,
    );
    expect(screen.getByRole('dialog', { name: 'A' }).className).toContain('top-[12vh]');
    rerender(<OverlayStackProvider><Modal open onClose={() => undefined}><Modal.Header><Modal.Title>A</Modal.Title></Modal.Header>x</Modal></OverlayStackProvider>);
    expect(screen.getByRole('dialog', { name: 'A' }).className).not.toContain('top-[12vh]');
  });

  it('the default modal is unchanged: heading with title and close button', () => {
    render(<OverlayStackProvider><Modal open onClose={() => undefined} ><Modal.Header><Modal.Title>Settings</Modal.Title></Modal.Header>x</Modal></OverlayStackProvider>);
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close dialog' })).toBeTruthy();
  });
});
