// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApplicationMenuButton } from '@lumacast/ui';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const onPlatform = (platform: string) => vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);

it('is left out on macOS, which has its own menu bar', () => {
  onPlatform('MacIntel');
  render(<ApplicationMenuButton onOpen={async () => {}} />);
  expect(screen.queryByRole('button')).toBeNull();
});

it.each(['Win32', 'Linux x86_64'])('opens the menu once under the button on %s, keeping the edited field focused', async (platform) => {
  onPlatform(platform);
  let close = () => {};
  const onOpen = vi.fn(() => new Promise<void>((resolve) => { close = resolve; }));
  render(<><input aria-label="Search" /><ApplicationMenuButton onOpen={onOpen} /></>);
  const field = screen.getByRole('textbox', { name: 'Search' });
  const button = screen.getByRole('button', { name: 'Application menu' });
  button.getBoundingClientRect = () => ({ left: 8, bottom: 36 }) as DOMRect;
  field.focus();
  expect(fireEvent.mouseDown(button)).toBe(false);
  button.focus();
  fireEvent.click(button);
  fireEvent.click(button);
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(8, 38);
  expect(document.activeElement).toBe(field);
  expect(button.getAttribute('aria-expanded')).toBe('true');
  await act(async () => close());
  expect(button.getAttribute('aria-expanded')).toBe('false');
});

it('recovers when the menu cannot open', async () => {
  onPlatform('Win32');
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  render(<ApplicationMenuButton onOpen={async () => { throw new Error('gone'); }} />);
  const button = screen.getByRole('button', { name: 'Application menu' });
  await act(async () => { fireEvent.click(button); });
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(log).toHaveBeenCalledOnce();
});
