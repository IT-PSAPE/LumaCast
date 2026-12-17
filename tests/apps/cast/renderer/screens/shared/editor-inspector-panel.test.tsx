import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { SlideElement } from '@lumacast/composition';

const mocks = vi.hoisted(() => {
  const editor = () => ({
    hasPendingChanges: false,
    isPushingChanges: false,
    saveChanges: vi.fn(async () => undefined),
  });
  return {
    selectedElement: null as SlideElement | null,
    selectedElementIds: [] as string[],
    currentOverlay: null as { id: string } | null,
    overlaysById: new Map<string, { background: unknown }>(),
    screens: { item: editor(), stage: editor(), overlay: editor(), theme: editor() },
  };
});

vi.mock('@renderer/contexts/canvas/canvas-context', () => ({
  useElements: () => ({ selectedElement: mocks.selectedElement, selectedElementIds: mocks.selectedElementIds }),
}));
vi.mock('@renderer/screens/item-editor/screen-context', () => ({
  useItemEditorScreen: () => ({ state: mocks.screens.item, actions: mocks.screens.item }),
}));
vi.mock('@renderer/screens/stage-editor/screen-context', () => ({
  useStageEditorScreen: () => ({ state: mocks.screens.stage, actions: mocks.screens.stage }),
}));
vi.mock('@renderer/screens/overlay-editor/screen-context', () => ({
  useOverlayEditorScreen: () => ({ state: mocks.screens.overlay, actions: mocks.screens.overlay }),
}));
vi.mock('@renderer/screens/theme-editor/screen-context', () => ({
  useThemeEditorScreen: () => ({ state: mocks.screens.theme, actions: mocks.screens.theme }),
}));
vi.mock('@renderer/contexts/asset-editor/asset-editor-context', () => ({
  useOverlayEditor: () => ({ currentOverlay: mocks.currentOverlay }),
}));
vi.mock('@renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({ overlaysById: mocks.overlaysById }),
}));

// Keep the real selection and panel components, with simple markers for their sections.
vi.mock('@renderer/features/inspector/use-shape-inspector', () => ({ useShapeInspector: () => ({ state: {}, actions: {} }) }));
vi.mock('@renderer/features/inspector/shape-element-inspector', () => ({
  TransformSection: () => <div data-testid="transform-section" />,
  AppearanceSection: () => <div data-testid="appearance-section" />,
  ImageMediaSection: () => null,
  ShapeStyleSections: () => <div data-testid="style-sections" />,
}));
vi.mock('@renderer/features/inspector/text-element-inspector', () => ({
  TextContentSection: () => <div data-testid="text-section" />,
  TextStyleSections: () => <div data-testid="text-style-sections" />,
}));
vi.mock('@renderer/features/inspector/video-element-inspector', () => ({
  VideoPreviewSection: () => <div data-testid="video-preview" />,
  VideoMediaSection: () => <div data-testid="video-media" />,
  VideoPlaybackSection: () => <div data-testid="video-playback" />,
}));
vi.mock('@renderer/features/inspector/binding-inspector', () => ({ BindingInspector: () => <div data-testid="text-link-section" /> }));
vi.mock('@renderer/features/inspector/multi-selection-inspector', () => ({ MultiSelectionInspector: () => <div data-testid="multi-selection-inspector" /> }));
vi.mock('@renderer/features/inspector/item-inspector', () => ({ ItemInspector: () => <div data-testid="item-inspector" /> }));
vi.mock('@renderer/features/inspector/slide-background-inspector', () => ({ SlideBackgroundInspector: () => <div data-testid="slide-background-inspector" /> }));
vi.mock('@renderer/features/inspector/stage-inspector', () => ({ StageInspector: () => <div data-testid="stage-inspector" /> }));
vi.mock('@renderer/features/inspector/slide-inspector', () => ({ SlideInspector: () => <div data-testid="slide-inspector" /> }));
vi.mock('@renderer/features/inspector/theme-inspector', () => ({ ThemeInspector: () => <div data-testid="theme-inspector" /> }));
vi.mock('@renderer/features/inspector/entity-background-inspector', () => ({
  EntityBackgroundInspector: ({ ownerId, background }: { ownerId: string; background: unknown }) =>
    <div data-testid="entity-background-inspector" data-owner={ownerId} data-background={JSON.stringify(background)} />,
}));

import { ElementInspector } from '@renderer/features/inspector/element-inspector';
import { ItemEditorInspectorPanel } from '@renderer/screens/item-editor/inspector-panel';
import { OverlayEditorInspectorPanel } from '@renderer/screens/overlay-editor/inspector-panel';
import { StageEditorInspectorPanel } from '@renderer/screens/stage-editor/inspector-panel';
import { ThemeEditorInspectorPanel } from '@renderer/screens/theme-editor/inspector-panel';

const editors = [
  { name: 'item', Panel: ItemEditorInspectorPanel, empty: 'item-inspector', textLink: false },
  { name: 'stage', Panel: StageEditorInspectorPanel, empty: 'stage-inspector', textLink: true },
  { name: 'overlay', Panel: OverlayEditorInspectorPanel, empty: 'slide-inspector', textLink: true },
  { name: 'theme', Panel: ThemeEditorInspectorPanel, empty: 'theme-inspector', textLink: false },
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.selectedElement = null;
  mocks.selectedElementIds = [];
  mocks.currentOverlay = null;
  mocks.overlaysById.clear();
  for (const editor of Object.values(mocks.screens)) {
    editor.hasPendingChanges = false;
    editor.isPushingChanges = false;
  }
});
afterEach(cleanup);

function selectText() {
  mocks.selectedElement = { id: 'el-1', slideId: 'slide-1', type: 'text', payload: {} } as SlideElement;
  mocks.selectedElementIds = ['el-1'];
}

describe('editor inspector panels', () => {
  it.each(editors)('wires the $name editor settings, text links and save action', ({ name, Panel, empty, textLink }) => {
    const { rerender } = render(<Panel />);
    expect(screen.getByTestId(empty)).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();

    selectText();
    rerender(<Panel />);
    expect(screen.queryByTestId(empty)).not.toBeInTheDocument();
    expect(screen.getByTestId('transform-section')).toBeInTheDocument();
    expect(screen.getByTestId('text-section')).toBeInTheDocument();
    expect(Boolean(screen.queryByTestId('text-link-section'))).toBe(textLink);
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();

    mocks.screens[name].hasPendingChanges = true;
    rerender(<Panel />);
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    for (const [editorName, editor] of Object.entries(mocks.screens)) {
      expect(editor.saveChanges, editorName).toHaveBeenCalledTimes(editorName === name ? 1 : 0);
    }
  });

  it('shows the shared multi-selection inspector instead of individual sections', () => {
    selectText();
    mocks.selectedElementIds.push('el-2');
    render(<ElementInspector><div data-testid="empty-inspector" /></ElementInspector>);

    expect(screen.getByTestId('multi-selection-inspector')).toBeInTheDocument();
    expect(screen.queryByTestId('text-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('empty-inspector')).not.toBeInTheDocument();
  });

  it('shows the overlay background for the current overlay while nothing is selected', () => {
    mocks.currentOverlay = { id: 'overlay-1' };
    mocks.overlaysById.set('overlay-1', { background: 'blue' });
    const { rerender } = render(<OverlayEditorInspectorPanel />);

    const background = screen.getByTestId('entity-background-inspector');
    expect(background).toHaveAttribute('data-owner', 'overlay-1');
    expect(background).toHaveAttribute('data-background', '"blue"');
    selectText();
    rerender(<OverlayEditorInspectorPanel />);
    expect(screen.queryByTestId('entity-background-inspector')).not.toBeInTheDocument();
  });

  it('disables saving while a save is in progress', () => {
    mocks.screens.item.hasPendingChanges = true;
    mocks.screens.item.isPushingChanges = true;
    render(<ItemEditorInspectorPanel />);

    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  });
});
