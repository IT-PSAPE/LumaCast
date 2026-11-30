import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AudioMeter, VolumeMeter, dbToGain, gainToDb } from '@lumacast/ui';

afterEach(cleanup);

describe('AudioMeter', () => {
  it('can hide labels while retaining tick marks', () => {
    const { container } = render(<AudioMeter value={50} ticks={[{ value: 0, label: '0' }, { value: 50, label: '50' }]} tickMarks tickLabels={false} />);
    const scale = container.querySelector('[aria-hidden="true"]');
    expect(scale?.querySelectorAll('span > span')).toHaveLength(2);
    expect(scale?.textContent).toBe('');
  });

  it('can hide the complete tick scale', () => {
    const { container } = render(<AudioMeter value={50} ticks={[{ value: 0, label: '0' }]} tickMarks={false} />);
    expect(container.querySelectorAll('[aria-hidden="true"]')).toHaveLength(0);
  });
});

describe('VolumeMeter gain mapping', () => {
  it('maps linear gain to and from decibels without changing the 0..2 contract', () => {
    expect(gainToDb(0)).toBe(-60);
    expect(gainToDb(1)).toBeCloseTo(0);
    expect(gainToDb(2)).toBeCloseTo(6.0206, 3);
    expect(dbToGain(0)).toBeCloseTo(1);
    expect(dbToGain(6.0206)).toBeCloseTo(2, 3);
  });

  it('exposes the live meter and an accessible slider, and keyboard gain change emits linear gain', () => {
    const onGainChange = vi.fn();
    render(<VolumeMeter value={-12} min={-60} max={0} gain={1} label="Microphone" onGainChange={onGainChange} />);
    expect(screen.getByRole('meter', { name: 'Microphone signal' })).toHaveAttribute('aria-valuenow', '-12');
    const slider = screen.getByRole('slider', { name: 'Microphone gain' });
    expect(slider).toHaveAttribute('aria-valuetext', '0.0 dB');
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(onGainChange).toHaveBeenCalledWith(expect.closeTo(dbToGain(0.1), 6));
  });

  it('announces mute while keeping the saved gain position', () => {
    render(<VolumeMeter value={-60} gain={1} muted label="Microphone" onGainChange={() => undefined} />);
    expect(screen.getByRole('slider', { name: 'Microphone gain' })).toHaveAttribute('aria-valuetext', 'Muted');
    const thumb = screen.getByRole('slider', { name: 'Microphone gain' });
    expect(thumb).toHaveAttribute('aria-valuenow', '0');
  });

  it('prevents gain changes on an inactive channel', () => {
    const onGainChange = vi.fn();
    render(<VolumeMeter value={-60} gain={1} disabled label="Microphone" onGainChange={onGainChange} />);
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuetext', 'Inactive');
    const slider = screen.getByRole('slider', { name: 'Microphone gain' });
    expect(slider).toBeDisabled();
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(onGainChange).not.toHaveBeenCalled();
  });

  it('dims the live signal while muted and keeps the gain handle visible', () => {
    const { container } = render(<VolumeMeter value={-12} gain={1} muted label="Microphone" onGainChange={() => undefined} />);
    expect(screen.getByRole('meter').parentElement).toHaveClass('opacity-50');
    expect(Array.from(container.querySelectorAll<HTMLElement>('*')).some((element) => element.classList.contains('bg-secondary'))).toBe(true);
  });

  it('applies the selected size to the horizontal and vertical bar and handle track', () => {
    const { container, rerender } = render(<VolumeMeter value={-12} gain={1} size="sm" label="Microphone" onGainChange={() => undefined} />);
    expect(container.querySelector('.cursor-ew-resize')).toHaveClass('h-indicator-md');
    expect(screen.getByRole('meter')).toHaveClass('h-indicator-md');
    expect(Array.from(container.querySelectorAll<HTMLElement>('*')).some((element) => element.className.toString().includes('hover:ring-(--border-color-strong)'))).toBe(true);

    rerender(<VolumeMeter value={-12} gain={1} size="md" orientation="vertical" label="Microphone" onGainChange={() => undefined} />);
    expect(container.querySelector('.cursor-ns-resize')).toHaveClass('w-2.5');
    expect(screen.getByRole('meter')).toHaveClass('w-2.5');
  });
});

describe('VolumeMeter thumb', () => {
  it('is a pill whose long axis spans the meter: wide on vertical, tall on horizontal', () => {
    const { rerender } = render(<VolumeMeter value={-12} gain={1} orientation="vertical" label="Mic" onGainChange={() => undefined} />);
    const vertical = screen.getByRole('slider', { name: 'Mic gain' }).parentElement;
    expect(vertical?.className).toContain('rounded-full');
    expect(vertical?.className).toContain('w-5');
    expect(vertical?.className).toContain('h-indicator-md');
    rerender(<VolumeMeter value={-12} gain={1} label="Mic" onGainChange={() => undefined} />);
    const horizontal = screen.getByRole('slider', { name: 'Mic gain' }).parentElement;
    expect(horizontal?.className).toContain('h-5');
    expect(horizontal?.className).toContain('w-indicator-md');
  });
});
