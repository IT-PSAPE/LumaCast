import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TriggersInspector } from '../../../../../../apps/cast/renderer/screens/macro-editor/triggers-inspector';

const mocks = vi.hoisted(() => ({ triggerType: 'slide.exit' as string | null }));
vi.mock('../../../../../../apps/cast/renderer/screens/macro-editor/screen-context', () => ({
  useMacroEditorScreen: () => ({ state: { currentMacro: { id: 'macro' } } }),
}));
vi.mock('../../../../../../apps/cast/renderer/contexts/slide-context', () => ({ useSlides: () => ({ slides: [{ id: 'slide' }] }) }));
vi.mock('../../../../../../apps/cast/renderer/features/automation/automation-context', () => ({
  useAutomation: () => ({ actions: {
    getBindingsForMacro: () => (mocks.triggerType ? [{ id: 'binding', triggerType: mocks.triggerType, sourceId: 'slide' }] : []), deleteBinding: vi.fn(),
  } }),
}));

afterEach(cleanup);

describe('TriggersInspector', () => {
  it.each([['slide.activate', 'on Activate'], ['slide.take', 'on Take'], ['slide.exit', 'on Exit']])('labels %s', (triggerType, label) => {
    mocks.triggerType = triggerType;
    render(<TriggersInspector />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });

  it('keeps its place in the list and says how to add one when there are none', () => {
    mocks.triggerType = null;
    render(<TriggersInspector />);
    expect(screen.getByRole('group', { name: 'Triggered by' })).toHaveTextContent('Right-click a slide');
    expect(screen.queryByRole('button', { name: 'Remove trigger' })).toBeNull();
  });
});
