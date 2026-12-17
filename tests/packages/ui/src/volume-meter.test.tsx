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

  it('shows each side and changes the gain from the keyboard', () => {
    const onGainChange = vi.fn();
    render(<VolumeMeter levels={{ left: -12, right: -20 }} gain={0.5} label="Microphone" onGainChange={onGainChange} />);
    expect(screen.getByRole('meter', { name: 'Microphone left level' })).toHaveAttribute('aria-valuenow', '-12');
    expect(screen.getByRole('meter', { name: 'Microphone right level' })).toHaveAttribute('aria-valuenow', '-20');
    const slider = screen.getByRole('slider', { name: 'Microphone volume' });
    expect(slider).toHaveAttribute('aria-valuetext', '-6.0 dB');
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(onGainChange).toHaveBeenCalledWith(expect.closeTo(dbToGain(-5.9), 2));
  });

  it('never shows a level past the handle', () => {
    render(<VolumeMeter levels={{ left: -3, right: -30 }} gain={dbToGain(-12)} label="Microphone" onGainChange={() => undefined} />);
    expect(Number(screen.getByRole('meter', { name: 'Microphone left level' }).getAttribute('aria-valuenow'))).toBeCloseTo(-12);
    expect(screen.getByRole('meter', { name: 'Microphone right level' })).toHaveAttribute('aria-valuenow', '-30');
  });

  it('keeps the handle at the top for a source boosted above 0 dB, and still says by how much', () => {
    render(<VolumeMeter levels={{ left: -3, right: -3 }} gain={2} label="Microphone" onGainChange={() => undefined} />);
    const slider = screen.getByRole('slider', { name: 'Microphone volume' });
    expect(slider).toHaveAttribute('aria-valuenow', '0');
    expect(slider).toHaveAttribute('aria-valuetext', '6.0 dB');
  });

  it('greys an inactive channel and leaves its volume editable', () => {
    const onGainChange = vi.fn();
    render(<VolumeMeter levels={{ left: -12, right: -12 }} gain={0.5} inactive label="Microphone" onGainChange={onGainChange} />);
    for (const meter of screen.getAllByRole('meter')) expect(meter).toHaveAttribute('aria-valuetext', 'Inactive');
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Microphone volume' }), { key: 'ArrowRight' });
    expect(onGainChange).toHaveBeenCalled();
  });

  it('prints the scale once, beside both bars', () => {
    render(<VolumeMeter levels={{ left: -12, right: -12 }} gain={1} ticks={[{ value: 0, label: '0' }, { value: -60, label: '-60' }]} orientation="vertical" label="Microphone" onGainChange={() => undefined} />);
    expect(screen.getAllByText('-60')).toHaveLength(1);
  });
});
