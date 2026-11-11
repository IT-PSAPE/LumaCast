import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { SelectionFrames, selectionFrameStyle } from '../../../../apps/stream/renderer/application/selection-frames';
import { createDefaultProject } from '../../../../apps/stream/shared/desktop-api';
import { createSource } from '../../../../apps/stream/renderer/shared/source-factory';

afterEach(cleanup);
const output = { width: 1000, height: 500 };
const make = (id: string, extra = {}) => ({ ...createSource('color', createDefaultProject().output, id), id, ...extra });

describe('SelectionFrames', () => {
  it('converts output rects to percentages and applies rotation', () => {
    const source = make('a');
    source.transform = { ...source.transform, rotation: 15 };
    expect(selectionFrameStyle({ source, rect: { x: 100, y: 50, width: 500, height: 250 } }, output))
      .toMatchObject({ left: '10%', top: '10%', width: '50%', height: '50%', transform: 'rotate(15deg)' });
  });

  it('does not rotate groups', () => {
    const group = make('g', { kind: 'group' });
    expect(selectionFrameStyle({ source: group, rect: { x: 0, y: 0, width: 1, height: 1 } }, output).transform).toBeUndefined();
  });

  it('renders handles only on the primary frame when resizing is allowed', () => {
    const frames = [make('a'), make('b', { locked: true })].map((source) => ({ source, rect: { x: 0, y: 0, width: 10, height: 10 } }));
    const { container, rerender } = render(<SelectionFrames frames={frames} output={output} canResize primarySourceId="a" modifierLabel="Ctrl" />);
    expect(container.querySelectorAll('.selection-frame')).toHaveLength(2);
    expect(container.querySelectorAll('.selection-frame.locked')).toHaveLength(1);
    expect(container.querySelectorAll('[data-resize-handle]')).toHaveLength(8);
    expect(container.querySelector('[data-resize-handle]')?.getAttribute('title')).toContain('Ctrl: crop');
    rerender(<SelectionFrames frames={frames} output={output} canResize={false} primarySourceId="a" modifierLabel="Ctrl" />);
    expect(container.querySelectorAll('[data-resize-handle]')).toHaveLength(0);
  });
});
