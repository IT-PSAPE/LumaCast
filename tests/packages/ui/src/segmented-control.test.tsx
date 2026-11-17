import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SegmentedControl, ToggleGroup } from '@lumacast/ui';

afterEach(cleanup);

function SingleControl({ onValueChange }: { onValueChange?: (value: string) => void }) {
  const [value, setValue] = useState('left');
  return (
    <SegmentedControl label="Alignment" value={value} onValueChange={(next) => { setValue(next); onValueChange?.(next); }}>
      <SegmentedControl.Icon value="left" title="Align left" aria-label="Align left">L</SegmentedControl.Icon>
      <SegmentedControl.Icon value="center" title="Align center" aria-label="Align center">C</SegmentedControl.Icon>
      <SegmentedControl.Icon value="right" title="Align right" aria-label="Align right">R</SegmentedControl.Icon>
    </SegmentedControl>
  );
}

function MultipleControl({ onValueChange }: { onValueChange?: (value: string[]) => void }) {
  const [value, setValue] = useState<string[]>(['bold']);
  return (
    <ToggleGroup aria-label="Formatting" value={value} onValueChange={(next) => { setValue(next); onValueChange?.(next); }}>
      <ToggleGroup.Icon value="bold" label="Bold">B</ToggleGroup.Icon>
      <ToggleGroup.Icon value="italic" label="Italic">I</ToggleGroup.Icon>
    </ToggleGroup>
  );
}

describe('SegmentedControl', () => {
  it('renders an accessible group with the selected item pressed', () => {
    render(<SingleControl />);
    expect(screen.getByRole('group', { name: 'Alignment' })).toBeTruthy();
    const left = screen.getByRole('button', { name: 'Align left' });
    expect(left.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Align center' }).getAttribute('aria-pressed')).toBe('false');
    expect(left.getAttribute('title')).toBe('Align left');
  });

  it('changes the selected value and cannot deselect the current choice', () => {
    const onValueChange = vi.fn();
    render(<SingleControl onValueChange={onValueChange} />);
    const left = screen.getByRole('button', { name: 'Align left' });
    fireEvent.click(screen.getByRole('button', { name: 'Align center' }));
    expect(onValueChange).toHaveBeenCalledWith('center');
    const center = screen.getByRole('button', { name: 'Align center' });
    expect(center.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(center);
    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(center.getAttribute('aria-pressed')).toBe('true');
    expect(left.getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps arrow, Home and End keyboard navigation', async () => {
    render(<SingleControl />);
    const left = screen.getByRole('button', { name: 'Align left' });
    left.focus();
    fireEvent.keyDown(left, { key: 'ArrowRight' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Align center' })));
    fireEvent.keyDown(document.activeElement as Element, { key: 'End' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Align right' })));
  });
});

describe('ToggleGroup', () => {
  it('toggles independent pressed buttons and reports the selected values', () => {
    const onValueChange = vi.fn();
    render(<MultipleControl onValueChange={onValueChange} />);
    const bold = screen.getByRole('button', { name: 'Bold' });
    const italic = screen.getByRole('button', { name: 'Italic' });
    expect(bold.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(italic);
    expect(onValueChange).toHaveBeenCalledWith(['bold', 'italic']);
    expect(italic.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(bold);
    expect(onValueChange).toHaveBeenLastCalledWith(['italic']);
  });

  it('keeps arrow-key roving focus in a multiple ToggleGroup', async () => {
    render(<MultipleControl />);
    const bold = screen.getByRole('button', { name: 'Bold' });
    bold.focus();
    fireEvent.keyDown(bold, { key: 'ArrowRight' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Italic' })));
  });
});
