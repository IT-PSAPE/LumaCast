// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ControlSlider } from '../../../../apps/flux/renderer/inspector/ControlSlider';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  // This page has no pointer capture.
  Object.assign(Element.prototype, { setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('takes a typed number, also at the end of the bar, and keeps its keys from the photos', () => {
  const onSet = vi.fn(), photos = vi.fn();
  window.addEventListener('keydown', photos);
  render(<ControlSlider label="Contrast" min={-100} max={100} step={1} value={100} subject="a" onDraft={() => {}} onCommit={() => {}} onCancel={() => {}} onSet={onSet} />);
  const number = document.querySelector('output')!, fill = document.querySelector('[style*="width: calc"]')!;
  // The fill lies over the number here, so presses have to go through it.
  expect(fill.className).toContain('pointer-events-none');
  fireEvent.pointerDown(number, { button: 0, isPrimary: true, clientX: 200 });
  fireEvent.pointerUp(number, { button: 0, isPrimary: true, clientX: 200 });
  const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Contrast' });
  for (const key of ['4', '5']) fireEvent.keyDown(field, { key });
  field.value = '45';
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(onSet).toHaveBeenCalledWith(45);
  expect(photos).not.toHaveBeenCalled();
  window.removeEventListener('keydown', photos);
});
