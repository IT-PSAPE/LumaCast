import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LAYER_PREVIEW_SLIDE } from '@lumacast/composition';
import { OverlayList } from '../../../../../../apps/cast/renderer/screens/overlay-editor/overlay-list';
import { StageList } from '../../../../../../apps/cast/renderer/screens/stage-editor/stage-list';
import { ThemeFamilyList } from '../../../../../../apps/cast/renderer/screens/theme-editor/theme-family-list';

const mocks = vi.hoisted(() => {
  const editor = {
    reorderOverlay: vi.fn(), duplicateOverlay: vi.fn(), deleteOverlay: vi.fn(),
    reorderStage: vi.fn(), duplicateStage: vi.fn(), deleteStage: vi.fn(),
    reorderTheme: vi.fn(), duplicateTheme: vi.fn(), deleteTheme: vi.fn(),
    requestNameFocus: vi.fn(),
  };
  const item = { id: 'x-1', name: 'X', width: 1280, height: 720, background: null, elements: [{ id: 'el' }] };
  const screen = { selectOverlay: vi.fn(), selectStage: vi.fn(), selectTheme: vi.fn() };
  return { editor, item, screen, list: null as null | Record<string, any>, row: null as null | Record<string, any> };
});

vi.mock('@renderer/contexts/asset-editor/asset-editor-context', () => ({
  useOverlayEditor: () => mocks.editor,
  useStageEditor: () => mocks.editor,
  useThemeEditor: () => mocks.editor,
}));

const screenState = vi.hoisted(() => ({ get: (): { state: Record<string, unknown> } => ({ state: {} }) }));
vi.mock('../../../../../../apps/cast/renderer/screens/overlay-editor/screen-context', () => ({
  useOverlayEditorScreen: () => ({ ...screenState.get(), actions: mocks.screen }),
}));
vi.mock('../../../../../../apps/cast/renderer/screens/stage-editor/screen-context', () => ({
  useStageEditorScreen: () => ({ ...screenState.get(), actions: mocks.screen }),
}));
vi.mock('../../../../../../apps/cast/renderer/screens/theme-editor/screen-context', () => ({
  useThemeEditorScreen: () => ({ ...screenState.get(), actions: mocks.screen }),
}));

vi.mock('../../../../../../apps/cast/renderer/screens/shared/resource-list', () => ({
  ResourceList: (props: Record<string, any>) => {
    mocks.list = props;
    return <>{props.renderRow(props.items[0], { isActive: true, selection: {}, onSelect: vi.fn(), onContextMenu: vi.fn() }) as ReactNode}</>;
  },
}));
vi.mock('../../../../../../apps/cast/renderer/screens/shared/resource-list-item', () => ({
  ResourceListItem: (props: Record<string, any>) => {
    mocks.row = props;
    return null;
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.list = null;
  mocks.row = null;
});

const cases = [
  {
    name: 'overlay',
    ui: () => <OverlayList />,
    items: { overlays: [{ ...mocks.item, animation: {} }] },
    scope: 'overlay-editor', label: 'Library overlays', noun: 'overlay',
    reorder: mocks.editor.reorderOverlay, duplicate: mocks.editor.duplicateOverlay, remove: mocks.editor.deleteOverlay,
    open: mocks.screen.selectOverlay, openArgs: ['x-1'], doubleClickRename: false,
    preview: { width: LAYER_PREVIEW_SLIDE.width, height: LAYER_PREVIEW_SLIDE.height },
  },
  {
    name: 'stage',
    ui: () => <StageList />,
    items: { stages: [mocks.item] },
    scope: 'stage-editor', label: 'Stages', noun: 'stage',
    reorder: mocks.editor.reorderStage, duplicate: mocks.editor.duplicateStage, remove: mocks.editor.deleteStage,
    open: mocks.screen.selectStage, openArgs: ['x-1'], doubleClickRename: false,
    preview: { width: 1280, height: 720 },
  },
  {
    name: 'theme',
    ui: () => <ThemeFamilyList themeType={'lyric' as never} themes={[mocks.item] as never} />,
    items: {},
    scope: 'theme-editor:lyric', label: 'lyric', noun: 'theme',
    reorder: mocks.editor.reorderTheme, duplicate: mocks.editor.duplicateTheme, remove: mocks.editor.deleteTheme,
    open: mocks.screen.selectTheme, openArgs: ['lyric', 'x-1'], doubleClickRename: true,
    preview: { width: 1280, height: 720 },
  },
];

describe('overlay, stage and theme editor lists', () => {
  it.each(cases)('$name list wires its editor into the shared list and row', (c) => {
    screenState.get = () => ({ state: { overlays: [], stages: [], themes: [], currentOverlayId: 'cur', currentStageId: 'cur', currentThemeId: 'cur', ...c.items } });
    render(c.ui());

    expect(mocks.list).toMatchObject({ currentId: 'cur', scope: c.scope, ariaLabel: c.label, reorder: c.reorder });
    mocks.list?.onOpen('x-1');
    expect(c.open).toHaveBeenCalledWith(...c.openArgs);

    expect(mocks.row).toMatchObject({
      id: 'x-1',
      name: 'X',
      noun: c.noun,
      onDuplicate: c.duplicate,
      onDelete: c.remove,
      onRename: mocks.editor.requestNameFocus,
      preview: expect.objectContaining(c.preview),
    });
    expect(Boolean(mocks.row?.renameOnDoubleClick)).toBe(c.doubleClickRename);
  });
});
