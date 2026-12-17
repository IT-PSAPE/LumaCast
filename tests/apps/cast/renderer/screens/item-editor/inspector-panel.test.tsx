import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { SlideElement } from '@lumacast/composition';

const mocks = vi.hoisted(() => ({
  selectedElement: null as SlideElement | null,
  selectedElementIds: [] as string[],
  hasPendingChanges: false,
  saveChanges: vi.fn(async () => undefined),
}));

vi.mock('@renderer/contexts/canvas/canvas-context', () => ({
  useElements: () => ({ selectedElement: mocks.selectedElement, selectedElementIds: mocks.selectedElementIds }),
}));

vi.mock('@renderer/screens/item-editor/screen-context', () => ({
  useItemEditorScreen: () => ({ state: { hasPendingChanges: mocks.hasPendingChanges, isPushingChanges: false }, actions: { saveChanges: mocks.saveChanges } }),
}));

// One stand-in per section of the element panel: what these tests cover is which of them each editor's panel lists.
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
vi.mock('@renderer/features/inspector/slide-background-inspector', () => ({ SlideBackgroundInspector: () => <div data-testid="background-inspector" /> }));

import { ItemEditorInspectorPanel } from '@renderer/screens/item-editor/inspector-panel';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.selectedElement = null;
  mocks.selectedElementIds = [];
  mocks.hasPendingChanges = false;
});

afterEach(cleanup);

describe('ItemEditorInspectorPanel', () => {
  it('shows its own settings, with no tabs, while nothing is selected', () => {
    render(<ItemEditorInspectorPanel />);

    expect(screen.getByTestId('item-inspector')).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  });

  it('shows one list of sections for a single text element', () => {
    mocks.selectedElement = { id: 'el-1', slideId: 'slide-1', type: 'text', payload: {} } as SlideElement;
    mocks.selectedElementIds = ['el-1'];
    render(<ItemEditorInspectorPanel />);

    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByTestId('item-inspector')).not.toBeInTheDocument();
    expect(screen.getByTestId('transform-section')).toBeInTheDocument();
    expect(screen.getByTestId('text-section')).toBeInTheDocument();
    expect(screen.queryByTestId('text-link-section')).not.toBeInTheDocument();
  });

  it('shows the multi-selection panel for several selected elements', () => {
    mocks.selectedElement = { id: 'el-1', slideId: 'slide-1', type: 'text', payload: {} } as SlideElement;
    mocks.selectedElementIds = ['el-1', 'el-2'];
    render(<ItemEditorInspectorPanel />);

    expect(screen.getByTestId('multi-selection-inspector')).toBeInTheDocument();
    expect(screen.queryByTestId('text-section')).not.toBeInTheDocument();
  });

  it('offers Save changes only while there is something to save, and saves through the editor', () => {
    const { rerender } = render(<ItemEditorInspectorPanel />);
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();

    mocks.hasPendingChanges = true;
    rerender(<ItemEditorInspectorPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(mocks.saveChanges).toHaveBeenCalledTimes(1);
  });
});
