import { createContext, useContext, useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import type { ThemeOwnerType } from '@lumacast/composition';
import { FileTrigger } from '../../components/form/file-trigger';
import { useThemeEditor } from '../../contexts/asset-editor/asset-editor-context';
import { useElements } from '../../contexts/canvas/canvas-context';
import { useWorkbench } from '../../contexts/workbench-context';
import { useCreateItem } from '../../features/items';
import { useResourceDrawer } from './resource-drawer-context';
import type { DrawerTab } from '../../types/ui';
import { AudioBinPanel } from '../../features/assets';
import { MediaBinPanel } from '../../features/assets';
import { ThemeBinPanel } from '../../features/assets';
import { DeckBinPanel } from '../../features/items';
import { AudioTransportControls, VideoTransportControls } from '../../features/playback';
import { SessionLockLine } from '../../features/session';
import {
  useAudioBinSort,
  useDeckBinSort,
  useMediaBinSort,
  useThemeBinSort,
  type BinSort,
} from '../../hooks/use-bin-sort';
import { useGridSize } from '../../hooks/use-grid-size';
import { BinControlsProvider, BinControlsSearchField, BinControlsViewOptions, type BinGridConfig } from '@renderer/components/controls/bin-controls';
import { mediaFileAccept } from '../../../shared/media-file-kinds';
import { Button, cn, ContextMenu, DropdownMenu, Tabs, ArrowDown, ArrowUp, DotsThree } from '@lumacast/ui';

const STANDARD_SORT_OPTIONS = [
  { key: 'name', label: 'Name' },
  { key: 'created', label: 'Date created' },
  { key: 'modified', label: 'Date modified' },
] as const;

const IMPORT_ACCEPT_BY_TAB = {
  image: mediaFileAccept('image'),
  video: mediaFileAccept('video'),
  audio: mediaFileAccept('audio'),
} as const;

interface ResourceDrawerContextValue {
  state: { drawerTab: DrawerTab };
  meta: {
    showImportAction: boolean;
  };
  actions: {
    setDrawerTab: (tab: DrawerTab) => void;
    openImport: () => void;
  };
}

const ResourceDrawerContext = createContext<ResourceDrawerContextValue | null>(null);

function useDrawer() {
  const context = useContext(ResourceDrawerContext);
  if (!context) throw new Error('ResourceDrawer parts must be used within ResourceDrawer.Root');
  return context;
}

function isImportTab(tab: DrawerTab): tab is keyof typeof IMPORT_ACCEPT_BY_TAB {
  return tab === 'image' || tab === 'video' || tab === 'audio';
}

function hasImportableFiles(transfer: DataTransfer, tab: DrawerTab): boolean {
  if (!isImportTab(tab)) return false;
  // File names and tracks are available after the drop. The importer reports
  // unsupported files and verifies ambiguous containers in main.
  return Array.from(transfer.items).some((item) => item.kind === 'file');
}

// ─── Root ─────────────────────────────────────────────────
// Owns drag/drop, the drawer context, and Tabs.Root. Holds the outer footer
// element so siblings (Header, Body) sit at one level below.
// Also owns bin-controls state (search, view mode, grid) so the single header
// row can host the search field and view options.

function Root({ children }: { children: ReactNode }) {
  const { drawerTab, setDrawerTab, drawerViewMode, setDrawerViewMode } = useResourceDrawer();
  const { importMedia } = useElements();
  const importInputRef = useRef<HTMLInputElement>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [searchValue, setSearchValue] = useState('');

  // useGridSize is a useState over localStorage, so each key must be read
  // in exactly one place. Call once per grid key unconditionally and select
  // the active one below (precedent: asset-editor-context useThemeFamily).
  const deckGrid = useGridSize('lumacast.grid-size.deck-bin', 6, 4, 8);
  const themeGrid = useGridSize('lumacast.grid-size.theme-bin', 6, 4, 8);
  const imageGrid = useGridSize('lumacast.grid-size.image-bin', 6, 4, 8);
  const videoGrid = useGridSize('lumacast.grid-size.video-bin', 3, 2, 4);

  // Search is transient: clear when host switches tabs
  useEffect(() => {
    setSearchValue('');
  }, [drawerTab]);

  const grid: BinGridConfig | null = useMemo(() => {
    switch (drawerTab) {
      case 'deck':
        return { value: deckGrid.gridSize, min: deckGrid.min, max: deckGrid.max, step: deckGrid.step, onChange: deckGrid.setGridSize };
      case 'themes':
        return { value: themeGrid.gridSize, min: themeGrid.min, max: themeGrid.max, step: themeGrid.step, onChange: themeGrid.setGridSize };
      case 'image':
        return { value: imageGrid.gridSize, min: imageGrid.min, max: imageGrid.max, step: imageGrid.step, onChange: imageGrid.setGridSize };
      case 'video':
        return { value: videoGrid.gridSize, min: videoGrid.min, max: videoGrid.max, step: videoGrid.step, onChange: videoGrid.setGridSize };
      case 'audio':
        return null;
    }
  }, [deckGrid.gridSize, deckGrid.min, deckGrid.max, deckGrid.step, deckGrid.setGridSize, themeGrid.gridSize, themeGrid.min, themeGrid.max, themeGrid.step, themeGrid.setGridSize, imageGrid.gridSize, imageGrid.min, imageGrid.max, imageGrid.step, imageGrid.setGridSize, videoGrid.gridSize, videoGrid.min, videoGrid.max, videoGrid.step, videoGrid.setGridSize, drawerTab]);

  function handleImport(event: ChangeEvent<HTMLInputElement>) {
    if (!event.target.files || event.target.files.length === 0) return;
    void importMedia(event.target.files, isImportTab(drawerTab) ? drawerTab : undefined);
    event.target.value = '';
  }

  function handleDragOver(event: React.DragEvent<HTMLElement>) {
    if (!hasImportableFiles(event.dataTransfer, drawerTab)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setIsDragOver(true);
  }

  function handleDragLeave(event: React.DragEvent<HTMLElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node)) return;
    setIsDragOver(false);
  }

  function handleDrop(event: React.DragEvent<HTMLElement>) {
    setIsDragOver(false);
    if (!isImportTab(drawerTab) || event.dataTransfer.files.length === 0) return;
    event.preventDefault();
    void importMedia(event.dataTransfer.files, drawerTab);
  }

  function handleTabChange(value: string) {
    setDrawerTab(value as DrawerTab);
  }

  const value: ResourceDrawerContextValue = {
    state: { drawerTab },
    meta: {
      showImportAction: isImportTab(drawerTab),
    },
    actions: { setDrawerTab, openImport: () => importInputRef.current?.click() },
  };

  return (
    <ResourceDrawerContext.Provider value={value}>
      <Tabs value={drawerTab} className="contents" onValueChange={handleTabChange}>
        <BinControlsProvider
          searchValue={searchValue}
          onSearchChange={setSearchValue}
          viewMode={drawerViewMode}
          onViewModeChange={setDrawerViewMode}
          grid={grid}
          onImport={isImportTab(drawerTab) ? value.actions.openImport : undefined}
        >
          <footer
            data-ui-region="resource-drawer"
            className={cn(
              // minmax(0,1fr): an implicit `auto` column would grow to the widest child's
              // min-content and push the header search/menu past the pane (clipped at 900px).
              'grid h-full min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr] overflow-hidden border-t bg-primary',
              isDragOver ? 'border-t-focus' : 'border-t-primary',
            )}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            <FileTrigger.Root
              hidden
              inputRef={importInputRef}
              accept={isImportTab(drawerTab) ? IMPORT_ACCEPT_BY_TAB[drawerTab] : 'image/*'}
              multiple
              onSelect={(_files, event) => handleImport(event)}
            />
            {children}
          </footer>
        </BinControlsProvider>
      </Tabs>
    </ResourceDrawerContext.Provider>
  );
}

// ─── Header ───────────────────────────────────────────────
// Single row: tab list, search field taking remaining width, and the
// Ellipsis options menu (which now holds view + size controls).

function Header() {
  const { state } = useDrawer();

  return (
    <div className="flex h-toolbar-sm items-center gap-1.5 border-b border-primary px-1">
      {/* w-auto overrides Tabs.List's own `w-full`, which would otherwise act as a
          flex basis of 100% and starve the search field. The list shrinks and
          scrolls when the pane is narrow, so the search and More menu stay visible. */}
      <Tabs.List aria-label="Resource tabs" divided={false} className="w-auto shrink min-w-0 overflow-x-auto scrollbar-hidden [&>*]:shrink-0">
        <Tabs.Tab value="deck">Deck</Tabs.Tab>
        <Tabs.Tab value="themes">Themes</Tabs.Tab>
        <Tabs.Tab value="image">Images</Tabs.Tab>
        <Tabs.Tab value="video">Videos</Tabs.Tab>
        <Tabs.Tab value="audio">Audio</Tabs.Tab>
      </Tabs.List>
      <div className="ml-auto min-w-28 w-full max-w-xs">
        <DrawerSearchField tab={state.drawerTab} />
      </div>
      <Toolbar />
    </div>
  );
}

function DrawerSearchField({ tab }: { tab: DrawerTab }) {
  switch (tab) {
    case 'deck': return <BinControlsSearchField placeholder="Search…" />;
    case 'themes': return <BinControlsSearchField placeholder="Search themes…" />;
    case 'image': return <BinControlsSearchField placeholder="Search image…" />;
    case 'video': return <BinControlsSearchField placeholder="Search video…" />;
    case 'audio': return <BinControlsSearchField placeholder="Search audio…" />;
  }

  return assertNever(tab);
}

// ─── Toolbar ──────────────────────────────────────────────
// Right-side controls: import file picker, more actions.

function Toolbar() {
  const { actions } = useDrawer();

  return (
    <div className="flex shrink-0 items-center gap-0.5 py-0.5">
      <MoreActionsMenu onImportClick={actions.openImport} />
    </div>
  );
}

// ─── More-actions dropdown ────────────────────────────────
// Per-tab content lives in named sub-components so each tab's
// actions stay co-located. Appended at the end: view-mode choices
// and (when applicable) the size slider.

function MoreActionsMenu({ onImportClick }: { onImportClick: () => void }) {
  return (
    <DropdownMenu
      align="end"
      className="min-w-64"
      trigger={<Button.Icon label="More actions" variant="ghost" size="md" className="*:size-4"><DotsThree /></Button.Icon>}
    >
      <MoreActionsMenuContent onImportClick={onImportClick} />
      <DropdownMenu.Separator />
      <BinControlsViewOptions />
    </DropdownMenu>
  );
}

function MoreActionsMenuContent({ onImportClick }: { onImportClick: () => void }) {
  const { state } = useDrawer();
  switch (state.drawerTab) {
    case 'deck': return <DeckMenuItems />;
    case 'image': return <ImageMenuItems onImportClick={onImportClick} />;
    case 'video': return <VideoMenuItems onImportClick={onImportClick} />;
    case 'audio': return <AudioMenuItems onImportClick={onImportClick} />;
    case 'themes': return <ThemesMenuItems />;
  }

  return assertNever(state.drawerTab);
}

function DeckMenuItems() {
  const { open: openCreateItem } = useCreateItem();
  const deckSort = useDeckBinSort();

  return (
    <>
      <DropdownMenu.Item label="New lyric" onSelect={() => openCreateItem('lyric')} />
      <DropdownMenu.Item label="New presentation" onSelect={() => openCreateItem('presentation')} />
      <DropdownMenu.Separator />
      <SortMenuItem sortKey="name" label="Name" sort={deckSort.sort} onChange={deckSort.setSort} />
      <SortMenuItem sortKey="created" label="Date created" sort={deckSort.sort} onChange={deckSort.setSort} />
      <SortMenuItem sortKey="modified" label="Date modified" sort={deckSort.sort} onChange={deckSort.setSort} />
      <SortMenuItem sortKey="slides" label="Slide count" sort={deckSort.sort} onChange={deckSort.setSort} />
    </>
  );
}

function ImageMenuItems({ onImportClick }: { onImportClick: () => void }) {
  const mediaSort = useMediaBinSort();
  return (
    <>
      <DropdownMenu.Item label="Import images" onSelect={onImportClick} />
      <DropdownMenu.Separator />
      <SortMenuItems options={STANDARD_SORT_OPTIONS} sort={mediaSort.sort} onChange={mediaSort.setSort} />
    </>
  );
}

function VideoMenuItems({ onImportClick }: { onImportClick: () => void }) {
  const mediaSort = useMediaBinSort();
  return (
    <>
      <DropdownMenu.Item label="Import videos" onSelect={onImportClick} />
      <DropdownMenu.Separator />
      <SortMenuItems options={STANDARD_SORT_OPTIONS} sort={mediaSort.sort} onChange={mediaSort.setSort} />
    </>
  );
}

function AudioMenuItems({ onImportClick }: { onImportClick: () => void }) {
  const audioSort = useAudioBinSort();
  return (
    <>
      <DropdownMenu.Item label="Import audio" onSelect={onImportClick} />
      <DropdownMenu.Separator />
      <SortMenuItems options={STANDARD_SORT_OPTIONS} sort={audioSort.sort} onChange={audioSort.setSort} />
    </>
  );
}

function ThemesMenuItems() {
  const { createTheme } = useThemeEditor();
  const { actions: { setWorkbenchMode } } = useWorkbench();
  const themeSort = useThemeBinSort();

  function handleCreateTheme(themeType: ThemeOwnerType) {
    createTheme(themeType);
    setWorkbenchMode('theme-editor');
  }

  return (
    <>
      <DropdownMenu.Item label="New lyric theme" onSelect={() => handleCreateTheme('lyric')} />
      <DropdownMenu.Item label="New presentation theme" onSelect={() => handleCreateTheme('presentation')} />
      <DropdownMenu.Separator />
      <SortMenuItems options={STANDARD_SORT_OPTIONS} sort={themeSort.sort} onChange={themeSort.setSort} />
    </>
  );
}

// ─── Body ─────────────────────────────────────────────────
// Single scrollable container; the active tab decides which bin panel renders.

function Body() {
  const { state } = useDrawer();
  switch (state.drawerTab) {
    case 'video': return <VideoBody />;
    case 'audio': return <AudioBody />;
    case 'deck': return <DeckBody />;
    case 'image': return <ImageBody />;
    case 'themes': return <ThemesBody />;
  }

  return assertNever(state.drawerTab);
}

// Video and audio arm a clip on the program output, so their bins keep the
// transport that drives the armed asset directly above them.

function VideoBody() {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="w-full shrink-0 border-b border-secondary bg-primary px-1">
        <SessionLockLine controls="show" className="px-2 pt-2" />
        <VideoTransportControls />
      </div>
      <div className="flex min-h-0 flex-1">
        <MediaBinPanel binKind="video" />
      </div>
    </div>
  );
}

function AudioBody() {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="w-full shrink-0 border-b border-secondary bg-primary px-1">
        <SessionLockLine controls="show" className="px-2 pt-2" />
        <AudioTransportControls />
      </div>
      <div className="flex min-h-0 flex-1">
        <AudioBinPanel />
      </div>
    </div>
  );
}

function DeckBody() {
  return (
    <div className="flex min-h-0 flex-1">
      <DeckBinPanel />
    </div>
  );
}

function ImageBody() {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SessionLockLine controls="show" className="shrink-0 px-3 py-2" />
      <div className="flex min-h-0 flex-1">
        <MediaBinPanel binKind="image" />
      </div>
    </div>
  );
}

function ThemesBody() {
  return (
    <div className="flex min-h-0 flex-1">
      <ThemeBinPanel />
    </div>
  );
}

// ─── Sort menu items helper ───────────────────────────────

interface SortMenuItemsProps<K extends string> {
  options: ReadonlyArray<{ key: K; label: string }>;
  sort: BinSort<K>;
  onChange: (next: BinSort<K>) => void;
}

function SortMenuItems<K extends string>({ options, sort, onChange }: SortMenuItemsProps<K>) {
  return (
    <>
      {options.map((option) => (
        <SortMenuItem key={option.key} sortKey={option.key} label={option.label} sort={sort} onChange={onChange} />
      ))}
    </>
  );
}

function SortMenuItem<K extends string>({
  sortKey,
  label,
  sort,
  onChange,
}: {
  sortKey: K;
  label: string;
  sort: BinSort<K>;
  onChange: (next: BinSort<K>) => void;
}) {
  const active = sort.key === sortKey;

  function handleClick() {
    onChange({
      key: sortKey,
      direction: active && sort.direction === 'asc'
        ? 'desc'
        : active ? 'asc' : sort.direction,
    });
  }

  return (
    <ContextMenu.Item onSelect={handleClick}>
      <span className="flex-1">{label}</span>
      {active && sort.direction === 'asc' && <ArrowUp className="size-icon-md" />}
      {active && sort.direction === 'desc' && <ArrowDown className="size-icon-md" />}
    </ContextMenu.Item>
  );
}

function assertNever(value: never): never {
  throw new Error(`Unhandled drawer tab: ${String(value)}`);
}

// ─── Public export ────────────────────────────────────────

export const ResourceDrawer = { Root, Header, Body };
