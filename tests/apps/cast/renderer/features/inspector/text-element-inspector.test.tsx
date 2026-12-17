import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SlideElement, TextElementPayload } from '@lumacast/composition';

const mocks = vi.hoisted(() => ({
  elements: {
    selectedElement: null as SlideElement | null,
    elementPayloadDraft: null as unknown,
    setElementPayloadDraft: vi.fn(),
  },
}));

vi.mock('@renderer/contexts/canvas/canvas-context', () => ({
  useElements: () => mocks.elements,
}));

import { TextContentSection, TextStyleSections } from '@renderer/features/inspector/text-element-inspector';

function renderText() {
  return render(<><TextContentSection /><TextStyleSections /></>);
}

function textPayload(overrides: Partial<TextElementPayload> = {}): TextElementPayload {
  return { text: 'Hello', fontFamily: 'Inter', fontSize: 32, color: '#ffffff', alignment: 'left', lineHeight: 1.25, ...overrides };
}

function selectText(payload: TextElementPayload) {
  mocks.elements.selectedElement = { id: 'el-1', slideId: 'slide-1', type: 'text' } as SlideElement;
  mocks.elements.elementPayloadDraft = payload;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Text sections letterSpacing', () => {
  it('defaults to 0 when absent', () => {
    selectText(textPayload());
    renderText();
    // Base UI's NumberField.Input renders type="text" under the hood (see
    // field.tsx), so its DOM value is the formatted string, not a number.
    expect(screen.getByLabelText('Letter spacing')).toHaveValue('0');
  });

  it('shows an authored value', () => {
    selectText(textPayload({ letterSpacing: 4 }));
    renderText();
    expect(screen.getByLabelText('Letter spacing')).toHaveValue('4');
  });

  it('persists an edited value through setElementPayloadDraft', () => {
    selectText(textPayload());
    renderText();

    fireEvent.change(screen.getByLabelText('Letter spacing'), { target: { value: '3' } });

    expect(mocks.elements.setElementPayloadDraft).toHaveBeenCalledWith(
      expect.objectContaining({ letterSpacing: 3, text: 'Hello' }),
    );
  });
});

describe('Text sections appearance toggles', () => {
  it('names the compact checkboxes from their visible labels', () => {
    selectText(textPayload());
    renderText();

    expect(screen.getByRole('checkbox', { name: 'Auto-fit' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Outline' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Drop shadow' })).toBeInTheDocument();
  });

  it('writes the letters\' outline into the text payload, not a box style', () => {
    selectText(textPayload());
    renderText();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Outline' }));

    expect(mocks.elements.setElementPayloadDraft).toHaveBeenCalledTimes(1);
  });
});

describe('Text sections content', () => {
  it('writes edited text through setElementPayloadDraft', () => {
    selectText(textPayload());
    renderText();

    fireEvent.change(screen.getByLabelText('Text content'), { target: { value: 'Sunday' } });

    expect(mocks.elements.setElementPayloadDraft).toHaveBeenCalledWith(expect.objectContaining({ text: 'Sunday' }));
  });

  it('turns off the controls of a locked text element', () => {
    selectText(textPayload({ locked: true }));
    renderText();

    expect(screen.getByLabelText('Text content')).toBeDisabled();
    expect(screen.getByLabelText('Letter spacing')).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Outline' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('renders nothing for an element that is not text', () => {
    mocks.elements.selectedElement = { id: 'el-1', slideId: 'slide-1', type: 'shape' } as SlideElement;
    mocks.elements.elementPayloadDraft = {};
    const { container } = renderText();

    expect(container).toBeEmptyDOMElement();
  });
});
