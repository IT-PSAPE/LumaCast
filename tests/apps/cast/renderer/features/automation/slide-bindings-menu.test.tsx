import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SlideBindingsMenu } from '../../../../../../apps/cast/renderer/features/automation/slide-bindings-menu';

const mocks = vi.hoisted(() => ({
  getBindingsForSourceTriggers: vi.fn(),
  deleteBinding: vi.fn(),
  setCurrentAutomationId: vi.fn(),
}));

vi.mock('@lumacast/ui', async () => {
  const actual = await vi.importActual<typeof import('@lumacast/ui')>('@lumacast/ui');
  return {
    ...actual,
    ContextMenu: {
      Submenu: ({ label, children, disabled }: { label: React.ReactNode; children: React.ReactNode; disabled?: boolean }) => (
        <section data-disabled={disabled ? 'true' : undefined}>
          <div data-testid="submenu-label">{label}</div>
          {children}
        </section>
      ),
      Item: ({ children, onSelect, disabled }: { children: React.ReactNode; onSelect?: () => void; disabled?: boolean }) => (
        <button type="button" disabled={disabled} onClick={onSelect}>{children}</button>
      ),
      Separator: () => <hr />,
    },
  };
});

vi.mock('../../../../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context', () => ({
  useOverlayEditor: () => ({ setCurrentOverlayId: vi.fn() }),
  useStageEditor: () => ({ setCurrentStageId: vi.fn() }),
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({ overlays: [], stages: [], mediaAssets: [] }),
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ actions: { setWorkbenchMode: vi.fn() } }),
}));

vi.mock('../../../../../../apps/cast/renderer/features/automation/automation-context', () => ({
  useAutomation: () => ({
    state: {
      cues: [{ id: 'cue-1', kind: 'stage.clear', payload: {} }],
      automations: [{ id: 'automation-1', name: 'Fade automation' }],
    },
    actions: {
      deleteBinding: mocks.deleteBinding,
      getBindingsForSourceTriggers: mocks.getBindingsForSourceTriggers,
      setCurrentAutomationId: mocks.setCurrentAutomationId,
    },
  }),
}));

function binding(overrides: Partial<{ id: string; triggerType: string; targetType: string; targetId: string }>) {
  return {
    id: 'binding-1',
    triggerType: 'slide.activate',
    sourceId: 'slide-1',
    targetType: 'cue',
    targetId: 'cue-1',
    config: {},
    enabled: true,
    createdAt: '',
    updatedAt: '',
    ...overrides,
  } as any;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('SlideBindingsMenu', () => {
  it('renders nothing when there are no bindings for the slide', () => {
    mocks.getBindingsForSourceTriggers.mockReturnValue([]);
    const { container } = render(<SlideBindingsMenu slideId="slide-1" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('asks for Activate, Take, and Exit bindings', () => {
    mocks.getBindingsForSourceTriggers.mockReturnValue([]);
    render(<SlideBindingsMenu slideId="slide-1" />);
    expect(mocks.getBindingsForSourceTriggers).toHaveBeenCalledWith(['slide.activate', 'slide.take', 'slide.exit'], 'slide-1');
  });

  it.each(['cue', 'automation'])('labels an Exit %s binding', (targetType) => {
    mocks.getBindingsForSourceTriggers.mockReturnValue([binding({ triggerType: 'slide.exit', targetType, targetId: targetType === 'cue' ? 'cue-1' : 'automation-1' })]);
    render(<SlideBindingsMenu slideId="slide-1" />);
    expect(screen.getByTestId('submenu-label').textContent).toContain(' · exit');
  });

  it('lists an activate-only cue binding without a take suffix (unchanged behaviour)', () => {
    mocks.getBindingsForSourceTriggers.mockReturnValue([
      binding({ id: 'b1', triggerType: 'slide.activate', targetType: 'cue', targetId: 'cue-1' }),
    ]);
    render(<SlideBindingsMenu slideId="slide-1" />);
    const label = screen.getByTestId('submenu-label');
    expect(label.textContent).toContain('Clear stage');
    expect(label.textContent).not.toContain('take');
  });

  it('lists a take-only automation binding with a distinguishing suffix', () => {
    mocks.getBindingsForSourceTriggers.mockReturnValue([
      binding({ id: 'b1', triggerType: 'slide.take', targetType: 'automation', targetId: 'automation-1' }),
    ]);
    render(<SlideBindingsMenu slideId="slide-1" />);
    const label = screen.getByTestId('submenu-label');
    expect(label.textContent).toContain('Fade automation');
    expect(label.textContent).toContain('take');
  });

  it('lists both activate and take bindings together, distinguishing them', () => {
    mocks.getBindingsForSourceTriggers.mockReturnValue([
      binding({ id: 'b1', triggerType: 'slide.activate', targetType: 'cue', targetId: 'cue-1' }),
      binding({ id: 'b2', triggerType: 'slide.take', targetType: 'automation', targetId: 'automation-1' }),
    ]);
    render(<SlideBindingsMenu slideId="slide-1" />);
    const labels = screen.getAllByTestId('submenu-label').map((el) => el.textContent ?? '');
    expect(labels).toHaveLength(2);
    expect(labels.some((text) => text.includes('Clear stage') && !text.includes('take'))).toBe(true);
    expect(labels.some((text) => text.includes('Fade automation') && text.includes('take'))).toBe(true);
  });

  it('removes a binding via the Remove item', () => {
    mocks.getBindingsForSourceTriggers.mockReturnValue([
      binding({ id: 'b1', triggerType: 'slide.take', targetType: 'automation', targetId: 'automation-1' }),
    ]);
    render(<SlideBindingsMenu slideId="slide-1" />);
    screen.getByRole('button', { name: 'Remove' }).click();
    expect(mocks.deleteBinding).toHaveBeenCalledWith('b1');
  });
});
