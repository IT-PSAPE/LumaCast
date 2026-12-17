import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { StatusBar, StatusFigures, type StatusFiguresProps } from '@lumacast/ui';

afterEach(cleanup);

function renderFigures(props: StatusFiguresProps) {
  return render(
    <StatusBar>
      <StatusBar.End data-testid="end"><StatusFigures {...props} /></StatusBar.End>
    </StatusBar>,
  );
}

const texts = () => Array.from(screen.getByTestId('end').children)
  .filter((node) => node.getAttribute('role') !== 'separator')
  .map((node) => node.textContent);

describe('StatusFigures', () => {
  it('renders every figure in order with dividers between them', () => {
    renderFigures({
      network: 'online', bitrateKbps: 6000, droppedFrames: 3, droppedPercent: 0.12,
      cpuPercent: 7.4, memoryBytes: 1.1 * 1024 ** 3, diskFreeBytes: 214e9, fps: 59.8,
    });
    expect(texts()).toEqual(['6,000 kbps', 'Dropped 3 (0.1%)', 'CPU 7%', 'Memory 1.1 GB', '214 GB free', '60 FPS']);
    expect(screen.getAllByRole('separator')).toHaveLength(5);
  });

  it('shows Online without a bitrate and Offline in the error tone', () => {
    const { rerender } = renderFigures({ network: 'online' });
    expect(screen.getByText('Online')).not.toBeNull();
    rerender(<StatusBar><StatusBar.End><StatusFigures network="offline" bitrateKbps={6000} /></StatusBar.End></StatusBar>);
    const offline = screen.getByText('Offline');
    expect(offline.className).toContain('text-error');
    expect(screen.queryByText(/kbps/)).toBeNull();
  });

  it('leaves out figures that are not known, never showing zero', () => {
    renderFigures({ cpuPercent: undefined, memoryBytes: null, fps: Number.NaN, diskFreeBytes: undefined });
    expect(screen.queryByText(/CPU|Memory|FPS|free|Online|Offline/)).toBeNull();
    expect(screen.queryAllByRole('separator')).toHaveLength(0);
  });

  it('shows a real zero when it is measured', () => {
    renderFigures({ cpuPercent: 0 });
    expect(screen.getByText('CPU 0%')).not.toBeNull();
  });

  it('shows dropped frames only while streaming and above zero, in the warning tone', () => {
    const { rerender } = renderFigures({ network: 'online', droppedFrames: 5 });
    expect(screen.queryByText(/Dropped/)).toBeNull();
    rerender(<StatusBar><StatusBar.End><StatusFigures network="online" bitrateKbps={4500} droppedFrames={0} /></StatusBar.End></StatusBar>);
    expect(screen.queryByText(/Dropped/)).toBeNull();
    rerender(<StatusBar><StatusBar.End><StatusFigures network="online" bitrateKbps={4500} droppedFrames={5} /></StatusBar.End></StatusBar>);
    expect(screen.getByText('Dropped 5').className).toContain('text-warning');
  });

  it('formats memory and disk with sensible units', () => {
    renderFigures({ memoryBytes: 512 * 1024 ** 2, diskFreeBytes: 1.5e12 });
    expect(screen.getByText('Memory 512 MB')).not.toBeNull();
    expect(screen.getByText('1.5 TB free')).not.toBeNull();
  });

  it('uses tabular figures and hides the signal bars from assistive tech', () => {
    renderFigures({ network: 'online', cpuPercent: 7 });
    expect(screen.getByText('CPU 7%').className).toContain('tabular-nums');
    const signal = screen.getByText('Online').querySelector('[aria-hidden="true"]');
    expect(signal?.children).toHaveLength(4);
    expect(Array.from(signal!.children).filter((bar) => bar.className.includes('opacity-30'))).toHaveLength(0);
  });

  it('dims unlit signal bars', () => {
    renderFigures({ network: 'offline' });
    const signal = screen.getByText('Offline').querySelector('[aria-hidden="true"]');
    expect(Array.from(signal!.children).filter((bar) => bar.className.includes('opacity-30'))).toHaveLength(4);
  });
});
