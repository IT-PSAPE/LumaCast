import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Children, type ReactElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SlideElement } from '@lumacast/composition';
import { ElementInspector } from '@renderer/features/inspector/element-inspector';

const mocks = vi.hoisted(() => ({
  elements: {
    selectedElement: null as SlideElement | null,
    selectedElementIds: [] as string[],
    elementDraft: null as null | { x: number; y: number; width: number; height: number; rotation: number; opacity: number; zIndex: number },
    elementPayloadDraft: null as unknown,
    lockAspectRatio: false,
    setElementDraft: vi.fn(),
    setElementPayloadDraft: vi.fn(),
    setLockAspectRatio: vi.fn(),
    alignSelection: vi.fn(),
  },
}));

vi.mock('@renderer/contexts/canvas/canvas-context', () => ({
  useElements: () => mocks.elements,
  useRenderScenes: () => ({ editScene: { width: 1920, height: 1080 } }),
}));

// The ui Select is a Base UI portal-based listbox that needs the workbench
// overlay stack; every other Field primitive this inspector uses (FieldInput,
// FieldIcon, FieldCheckbox) is self-contained, so only Select is swapped for a
// native <select> here — the goal is
// testing this inspector's wiring, not re-testing the Field kit itself.
vi.mock('@lumacast/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lumacast/ui')>();
  function SelectStub({ value, onValueChange, children, label }: { value: string; onValueChange: (value: string) => void; children?: ReactNode; label?: string }) {
    const options = Children.toArray(children).map((child) => (child as ReactElement<{ value: string; children: ReactNode }>).props);
    return (
      <select aria-label={label} value={value} onChange={(event) => onValueChange(event.target.value)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.children}
          </option>
        ))}
      </select>
    );
  }
  return { ...actual, Select: SelectStub };
});

function shapeElement(overrides: Partial<SlideElement> = {}): SlideElement {
  return {
    id: 'el-shape', slideId: 'slide-1', type: 'shape',
    x: 0, y: 0, width: 100, height: 100, rotation: 0, opacity: 1, zIndex: 0, layer: 'content',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    // fillEnabled/strokeEnabled explicit false: readVisualPayload defaults a
    // shape's fillEnabled to true and strokeEnabled to (borderWidth>0), which
    // would otherwise pull in ColorPicker/Popover (a separate overlay-stack
    // dependency) — out of scope for these tests.
    payload: { fillColor: '#ffffff', fillEnabled: false, borderColor: '#111111', borderWidth: 0, borderRadius: 0, strokeEnabled: false, shadowEnabled: false },
    ...overrides,
  } as SlideElement;
}

function imageElement(payloadOverrides: Record<string, unknown> = {}): SlideElement {
  return {
    id: 'el-image', slideId: 'slide-1', type: 'image',
    x: 0, y: 0, width: 200, height: 100, rotation: 0, opacity: 1, zIndex: 0, layer: 'content',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    payload: { src: 'asset://a.png', ...payloadOverrides },
  } as SlideElement;
}

function select(element: SlideElement, overrides: Partial<typeof mocks.elements> = {}) {
  mocks.elements.selectedElement = element;
  mocks.elements.selectedElementIds = [element.id];
  mocks.elements.elementDraft = {
    x: element.x, y: element.y, width: element.width, height: element.height,
    rotation: element.rotation, opacity: element.opacity, zIndex: element.zIndex,
  };
  mocks.elements.elementPayloadDraft = element.payload;
  mocks.elements.lockAspectRatio = false;
  Object.assign(mocks.elements, overrides);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ElementInspector shape sections: aspect-ratio lock', () => {
  it('is reachable: clicking the lock button calls setLockAspectRatio', () => {
    select(shapeElement());
    render(<ElementInspector>{null}</ElementInspector>);
    const button = screen.getByTitle('Lock aspect ratio');
    expect(button).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(button);

    expect(mocks.elements.setLockAspectRatio).toHaveBeenCalledTimes(1);
    const updater = mocks.elements.setLockAspectRatio.mock.calls[0][0] as (current: boolean) => boolean;
    expect(updater(false)).toBe(true);
  });

  it('shows the locked icon state when lockAspectRatio is already true', () => {
    select(shapeElement(), { lockAspectRatio: true });
    render(<ElementInspector>{null}</ElementInspector>);
    expect(screen.getByTitle('Lock aspect ratio')).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('ElementInspector shape sections: appearance toggles', () => {
  it('names the compact checkboxes from their visible section labels', () => {
    select(shapeElement());
    render(<ElementInspector>{null}</ElementInspector>);

    expect(screen.getByRole('checkbox', { name: 'Fill' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Outline' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Drop shadow' })).toBeInTheDocument();
  });
});

describe('ElementInspector shape sections: align', () => {
  it('aligns the single element locally', () => {
    select(shapeElement());
    render(<ElementInspector>{null}</ElementInspector>);

    expect(screen.getByText('Transform')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Align left'));

    expect(mocks.elements.setElementDraft).toHaveBeenCalledTimes(1);
    expect(mocks.elements.alignSelection).not.toHaveBeenCalled();
  });
});

describe('ElementInspector shape sections: order', () => {
  it('lists the sections of a shape in the panel order, with its name row first', () => {
    select(shapeElement());
    render(<ElementInspector>{null}</ElementInspector>);

    const titles = screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent);
    expect(titles).toEqual(['Transform', 'Appearance', 'Fill', 'Outline', 'Drop shadow']);
    expect(screen.getByText('Shape')).toBeInTheDocument();
  });

  it('shows what is passed in while nothing is selected', () => {
    select(shapeElement());
    mocks.elements.selectedElement = null;
    mocks.elements.selectedElementIds = [];
    render(<ElementInspector><p>Nothing selected</p></ElementInspector>);

    expect(screen.getByText('Nothing selected')).toBeInTheDocument();
    expect(screen.queryByText('Transform')).not.toBeInTheDocument();
  });
});

describe('ElementInspector shape sections: locked element', () => {
  it('turns off the controls of every section and keeps the sections open and closable', () => {
    select(shapeElement({ payload: { locked: true, fillEnabled: false, strokeEnabled: false, shadowEnabled: false } as never }));
    render(<ElementInspector>{null}</ElementInspector>);

    expect(screen.getByRole('spinbutton', { name: 'X' })).toBeDisabled();
    expect(screen.getByRole('spinbutton', { name: 'Opacity' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Fill' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Transform' })).toBeEnabled();
  });
});

describe('ElementInspector shape sections: appearance', () => {
  it('writes the radius into the visual payload', () => {
    select(shapeElement());
    render(<ElementInspector>{null}</ElementInspector>);

    const radius = screen.getByRole('spinbutton', { name: 'Radius' });
    fireEvent.change(radius, { target: { value: '12' } });
    fireEvent.blur(radius);

    expect(mocks.elements.setElementPayloadDraft).toHaveBeenCalledWith(expect.objectContaining({ borderRadius: 12 }));
  });
});

describe('ElementInspector shape sections: reset rotation', () => {
  it('sets rotation to 0 via the reset-rotation button', () => {
    select(shapeElement({ rotation: 45 }));
    render(<ElementInspector>{null}</ElementInspector>);

    fireEvent.click(screen.getByTitle('Reset rotation'));

    expect(mocks.elements.setElementDraft).toHaveBeenCalledTimes(1);
    const updater = mocks.elements.setElementDraft.mock.calls[0][0] as (current: typeof mocks.elements.elementDraft) => unknown;
    expect(updater(mocks.elements.elementDraft)).toMatchObject({ rotation: 0 });
  });
});

describe('ElementInspector shape sections: media fit (image elements)', () => {
  it('shows a Media section defaulting to cover when no fit is authored', () => {
    select(imageElement());
    render(<ElementInspector>{null}</ElementInspector>);
    expect(screen.getByText('Media')).toBeInTheDocument();
    expect(screen.getByRole('combobox')).toHaveValue('cover');
  });

  it('reflects an explicit authored fit', () => {
    select(imageElement({ fit: 'contain' }));
    render(<ElementInspector>{null}</ElementInspector>);
    expect(screen.getByRole('combobox')).toHaveValue('contain');
  });

  it('persists a new fit through setElementPayloadDraft', () => {
    select(imageElement());
    render(<ElementInspector>{null}</ElementInspector>);

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'fill' } });

    expect(mocks.elements.setElementPayloadDraft).toHaveBeenCalledWith(
      expect.objectContaining({ fit: 'fill', src: 'asset://a.png' }),
    );
  });

  it('omits the Media section for a non-media element', () => {
    select(shapeElement());
    render(<ElementInspector>{null}</ElementInspector>);
    expect(screen.queryByText('Media')).not.toBeInTheDocument();
  });
});
