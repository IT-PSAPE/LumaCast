import { FlowArrow, Layout, MagnifyingGlass, Monitor, Stack } from '@phosphor-icons/react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { getItemTypeLabel } from '@lumacast/composition';
import type { ItemRef, ItemType, MediaAsset, Overlay, Stage } from '@lumacast/composition';
import { ItemIcon, MediaAssetIcon } from '@renderer/components/display/entity-icon';
import { PlaylistIcon } from '@renderer/components/display/playlist-icon';
import { useCast } from '@renderer/contexts/app-context';
import { useNavigation } from '@renderer/contexts/navigation-context';
import { useWorkbench } from '@renderer/contexts/workbench-context';
import { useProjectContent } from '@renderer/contexts/use-project-content';
import { useAudio, usePresentationMediaLayer, useVideo } from '@renderer/contexts/playback/playback-context';
import {
  useOverlayEditor,
  useStageEditor,
  useThemeEditor,
} from '@renderer/contexts/asset-editor/asset-editor-context';
import { Button, Label, ListRow, Modal, TextField } from '@lumacast/ui';
import { useCommandPalette } from '../contexts/command-palette-context';
import { useAutomation } from '../features/automation';

type ResultKind =
  | 'playlist'
  | 'presentation'
  | 'lyric'
  | 'overlay'
  | 'theme'
  | 'stage'
  | 'media'
  | 'audio'
  | 'automation';

interface ResultItem {
  id: string;
  kind: ResultKind;
  label: string;
  subtitle?: string;
  icon: ResultIcon;
  onSelect: () => void;
  keepOpen?: boolean;
}

type ResultIcon =
  | { kind: 'playlist'; icon: string | null }
  | { kind: 'item'; entity: ItemRef }
  | { kind: 'overlay' }
  | { kind: 'theme' }
  | { kind: 'stage' }
  | { kind: 'media'; asset: MediaAsset }
  | { kind: 'automation' };

const SECTION_ORDER: Array<{ kind: ResultKind; title: string }> = [
  { kind: 'playlist', title: 'Playlists' },
  { kind: 'lyric', title: 'Lyrics' },
  { kind: 'presentation', title: 'Presentations' },
  { kind: 'overlay', title: 'Overlays' },
  { kind: 'theme', title: 'Themes' },
  { kind: 'stage', title: 'Stages' },
  { kind: 'media', title: 'Media' },
  { kind: 'audio', title: 'Audio' },
  { kind: 'automation', title: 'Automations' },
];

const SECTION_BY_KIND = new Map(SECTION_ORDER.map((entry, index) => [entry.kind, { ...entry, order: index }]));

const RESULT_LIMIT = 50;

export function CommandPalette() {
  const { isOpen, close } = useCommandPalette();
  const { snapshot } = useCast();
  const {
    presentations, lyrics, mediaAssets,
    presentationThemes, lyricThemes,
  } = useProjectContent();
  const navigation = useNavigation();
  const { actions: workbenchActions } = useWorkbench();
  const overlayEditor = useOverlayEditor();
  const themeEditor = useThemeEditor();
  const stageEditor = useStageEditor();
  const { setMediaLayerAsset } = usePresentationMediaLayer();
  const video = useVideo();
  const audio = useAudio();
  const { state: { automations }, actions: { setCurrentAutomationId } } = useAutomation();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const backRef = useRef<HTMLButtonElement | null>(null);
  const pressedButtonRef = useRef<HTMLButtonElement | null>(null);
  const listId = useId();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [mediaId, setMediaId] = useState<string | null>(null);
  const [failedPreview, setFailedPreview] = useState<string | null>(null);
  const openedMedia = mediaAssets.find((asset) => asset.id === mediaId) ?? null;
  const previewSrc = openedMedia?.thumbnailSrc || (openedMedia?.type === 'image' ? openedMedia.src : null);

  useEffect(() => {
    if (!isOpen) {
      setQuery('');
      setActiveIndex(0);
      setMediaId(null);
      setFailedPreview(null);
      return;
    }
    queueMicrotask(() => {
      inputRef.current?.focus();
    });
  }, [isOpen]);

  useEffect(() => {
    if (mediaId) backRef.current?.focus();
  }, [mediaId]);

  useEffect(() => {
    const cancel = () => { pressedButtonRef.current = null; };
    window.addEventListener('blur', cancel);
    return () => window.removeEventListener('blur', cancel);
  }, []);

  const results = useMemo<ResultItem[]>(() => {
    if (!snapshot) return [];

    const playlistItems: ResultItem[] = snapshot.playlists.map((playlist) => ({
      id: `playlist:${playlist.id}`,
      kind: 'playlist',
      label: playlist.name,
      subtitle: 'Playlist',
      icon: { kind: 'playlist', icon: playlist.icon },
      onSelect: () => {
        navigation.setCurrentPlaylistId(playlist.id);
        workbenchActions.setWorkbenchMode('show');
      },
    }));

    function itemResults(type: ItemType, items: Array<{ id: string; title: string }>): ResultItem[] {
      return items.map((item) => {
        const itemRef: ItemRef = { type, id: item.id };
        return {
          id: `${type}:${item.id}`,
          kind: type,
          label: item.title,
          subtitle: getItemTypeLabel(type),
          icon: { kind: 'item', entity: itemRef },
          onSelect: () => {
            navigation.browseItem(itemRef);
            workbenchActions.setWorkbenchMode('item-editor');
          },
        };
      });
    }

    const presentationResults = itemResults('presentation', presentations);
    const lyricResults = itemResults('lyric', lyrics);

    const overlayResults: ResultItem[] = overlayEditor.overlays.map((overlay: Overlay) => ({
      id: `overlay:${overlay.id}`,
      kind: 'overlay',
      label: overlay.name,
      subtitle: 'Overlay',
      icon: { kind: 'overlay' },
      onSelect: () => {
        overlayEditor.setCurrentOverlayId(overlay.id);
        workbenchActions.setWorkbenchMode('overlay-editor');
      },
    }));

    function themeResultsFor(themeType: ItemType, themes: Array<{ id: string; name: string }>): ResultItem[] {
      return themes.map((theme) => ({
        id: `theme:${themeType}:${theme.id}`,
        kind: 'theme',
        label: theme.name,
        subtitle: `Theme · ${getItemTypeLabel(themeType)}`,
        icon: { kind: 'theme' },
        onSelect: () => {
          themeEditor.openThemeEditor(themeType, theme.id);
          workbenchActions.setWorkbenchMode('theme-editor');
        },
      }));
    }

    const themeResults: ResultItem[] = [
      ...themeResultsFor('lyric', lyricThemes),
      ...themeResultsFor('presentation', presentationThemes),
    ];

    const stageResults: ResultItem[] = stageEditor.stages.map((stage: Stage) => ({
      id: `stage:${stage.id}`,
      kind: 'stage',
      label: stage.name,
      subtitle: 'Stage layout',
      icon: { kind: 'stage' },
      onSelect: () => {
        stageEditor.setCurrentStageId(stage.id);
        workbenchActions.setWorkbenchMode('stage-editor');
      },
    }));

    const mediaResults: ResultItem[] = mediaAssets
      .filter((asset: MediaAsset) => asset.type !== 'audio')
      .map((asset) => ({
        id: `media:${asset.id}`,
        kind: 'media',
        label: asset.name,
        subtitle: `Media · ${asset.type}`,
        icon: { kind: 'media', asset },
        keepOpen: true,
        onSelect: () => setMediaId(asset.id),
      }));

    const audioResults: ResultItem[] = mediaAssets
      .filter((asset: MediaAsset) => asset.type === 'audio')
      .map((asset) => ({
        id: `audio:${asset.id}`,
        kind: 'audio',
        label: asset.name,
        subtitle: 'Audio',
        icon: { kind: 'media', asset },
        keepOpen: true,
        onSelect: () => setMediaId(asset.id),
      }));

    const automationResults: ResultItem[] = automations.map((automation) => ({
      id: `automation:${automation.id}`,
      kind: 'automation',
      label: automation.name,
      subtitle: automation.description || 'Automation',
      icon: { kind: 'automation' },
      onSelect: () => {
        setCurrentAutomationId(automation.id);
        workbenchActions.setWorkbenchMode('automation-editor');
      },
    }));

    const all: ResultItem[] = [
      ...playlistItems,
      ...presentationResults,
      ...lyricResults,
      ...overlayResults,
      ...themeResults,
      ...stageResults,
      ...mediaResults,
      ...audioResults,
      ...automationResults,
    ];

    const trimmed = query.trim().toLowerCase();
    if (!trimmed) {
      return all.slice(0, RESULT_LIMIT);
    }

    return all
      .map((item) => ({ item, score: scoreMatch(item, trimmed) }))
      .filter((scored) => scored.score > 0)
      .sort((left, right) => right.score - left.score || left.item.label.localeCompare(right.item.label))
      .map(({ item }) => item)
      .slice(0, RESULT_LIMIT);
  }, [
    snapshot, presentations, lyrics, mediaAssets,
    presentationThemes, lyricThemes,
    overlayEditor, themeEditor, stageEditor, automations, setCurrentAutomationId,
    query, navigation, workbenchActions,
  ]);

  const sectionedResults = useMemo(() => groupBySection(results), [results]);

  useEffect(() => {
    if (activeIndex >= results.length) setActiveIndex(0);
  }, [results, activeIndex]);

  // Keep the active option in view when arrowing through a long list.
  useEffect(() => {
    if (!isOpen) return;
    document.getElementById(`${listId}-option-${activeIndex}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [isOpen, activeIndex, listId]);

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.getModifierState?.('AltGraph')
      || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (event.key === 'Tab') {
      // Focus stays in the search field: results are chosen with the arrow keys,
      // so Tab must not walk out of the palette into the workbench behind it.
      event.preventDefault();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((prev) => (results.length === 0 ? 0 : (prev + 1) % results.length));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((prev) => (results.length === 0 ? 0 : (prev - 1 + results.length) % results.length));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target = results[activeIndex];
      if (!target || event.repeat) return;
      selectResult(target);
    }
  }

  function selectResult(target: ResultItem) {
    target.onSelect();
    if (!target.keepOpen) close();
  }

  function applyMedia() {
    if (!openedMedia) return;
    if (openedMedia.type === 'audio') audio.armAudio(openedMedia.id);
    else if (openedMedia.type === 'video') video.armVideo(openedMedia.id);
    else {
      workbenchActions.setDrawerTab('image');
      setMediaLayerAsset(openedMedia.id);
    }
    setMediaId(null);
    close();
  }

  function handleMediaKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const button = event.target;
    if (event.key !== ' ' || !event.repeat) pressedButtonRef.current = null;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (!(button instanceof HTMLButtonElement)) return;
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey
      || event.nativeEvent.isComposing || document.activeElement !== button) {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.nativeEvent.isComposing) pressedButtonRef.current = null;
      event.preventDefault();
      return;
    }
    if (event.key === ' ') {
      event.preventDefault();
      pressedButtonRef.current = button;
    }
  }

  function handleMediaKeyUp(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== ' ') return;
    const button = pressedButtonRef.current;
    pressedButtonRef.current = null;
    if (!(event.target instanceof HTMLButtonElement)) return;
    event.preventDefault();
    if (button === event.target && document.activeElement === button && !event.metaKey && !event.ctrlKey
      && !event.altKey && !event.shiftKey && !event.nativeEvent.isComposing) button.click();
  }

  return (
    <Modal open={isOpen} onClose={close} placement="top" size="sm"><Modal.Title className="sr-only">Command palette</Modal.Title>
      {openedMedia ? (
        <div data-shortcut-id={openedMedia.id} className="flex flex-col gap-3 p-4" onKeyDownCapture={handleMediaKeyDown}
          onKeyUpCapture={handleMediaKeyUp} onBlurCapture={() => { pressedButtonRef.current = null; }}>
          {previewSrc && previewSrc !== failedPreview ? (
            <img src={previewSrc} alt="" className="max-h-40 w-full rounded-control bg-secondary object-contain"
              onError={() => setFailedPreview(previewSrc)} />
          ) : null}
          <div className="flex items-center gap-2">
            <MediaAssetIcon asset={openedMedia} className="size-icon-md" />
            <Label.md>{openedMedia.name}</Label.md>
          </div>
          <div className="flex justify-end gap-2">
            <Button ref={backRef} variant="ghost" onClick={() => { setMediaId(null); queueMicrotask(() => inputRef.current?.focus()); }}>Back</Button>
            <Button variant="primary" onClick={applyMedia}>{openedMedia.type === 'image' ? 'Apply' : 'Play'}</Button>
          </div>
        </div>
      ) : <>
            <div className="p-2">
              <TextField
                ref={inputRef}
                aria-label="Search commands"
                value={query}
                onValueChange={(next) => { setQuery(next); setActiveIndex(0); }}
                onKeyDown={handleKeyDown}
                placeholder="Search playlists, items, overlays, themes, stages, media…"
                autoComplete="off"
                spellCheck={false}
                inputProps={{
                  role: 'combobox',
                  'aria-expanded': results.length > 0,
                  'aria-controls': `${listId}-listbox`,
                  'aria-autocomplete': 'list',
                  'aria-activedescendant': results.length > 0 ? `${listId}-option-${activeIndex}` : undefined,
                }}
              >
                <span className="order-first flex shrink-0 items-center text-secondary"><MagnifyingGlass className="size-icon-md" /></span>
              </TextField>
            </div>
            <div className="overflow-y-auto px-1 py-1 max-h-[50vh]">
              {results.length === 0 ? (
                <div className="px-3 py-6 text-center text-body-sm text-secondary">
                  {snapshot ? 'No matches' : 'Loading…'}
                </div>
              ) : (
                <div role="listbox" id={`${listId}-listbox`} aria-label="Results" className="flex flex-col">
                  {sectionedResults.map(({ kind, title, items }) => (
                    <div key={kind} role="group" aria-label={title} className="flex flex-col">
                      <h3 className="px-3 pt-2 pb-1 text-annotation uppercase text-tertiary">
                        {title}
                      </h3>
                      <ul role="presentation" className="flex flex-col">
                        {items.map((item) => {
                          const flatIndex = results.indexOf(item);
                          const isActive = flatIndex === activeIndex;
                          return (
                            <li key={item.id} role="presentation">
                              <ListRow
                                as="button"
                                density="compact"
                                selected={isActive}
                                onClick={() => selectResult(item)}
                                surfaceProps={{
                                  role: 'option',
                                  id: `${listId}-option-${flatIndex}`,
                                  tabIndex: -1,
                                  'aria-selected': isActive,
                                  onMouseEnter: () => setActiveIndex(flatIndex),
                                }}
                              >
                                <ListRow.Leading><ResultIconView icon={item.icon} /></ListRow.Leading>
                                <ListRow.Content><Label.md className="truncate">{item.label}</Label.md></ListRow.Content>
                                {item.subtitle ? <ListRow.Trailing><Label.sm tone="muted">{item.subtitle}</Label.sm></ListRow.Trailing> : null}
                              </ListRow>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </div>
      </>}
    </Modal>
  );
}

function ResultIconView({ icon }: { icon: ResultIcon }) {
  switch (icon.kind) {
    case 'item': return <ItemIcon entity={icon.entity} className="size-icon-md" />;
    case 'media': return <MediaAssetIcon asset={icon.asset} className="size-icon-md" />;
    case 'playlist': return <PlaylistIcon icon={icon.icon} />;
    case 'overlay': return <Stack className="size-icon-md" />;
    case 'theme': return <Layout className="size-icon-md" />;
    case 'stage': return <Monitor className="size-icon-md" />;
    case 'automation': return <FlowArrow className="size-icon-md" />;
  }

  return assertNever(icon);
}

function assertNever(value: never): never {
  throw new Error(`Unhandled result icon: ${String(value)}`);
}

function groupBySection(items: ResultItem[]): Array<{ kind: ResultKind; title: string; items: ResultItem[] }> {
  const groups = new Map<ResultKind, ResultItem[]>();
  for (const item of items) {
    const list = groups.get(item.kind) ?? [];
    list.push(item);
    groups.set(item.kind, list);
  }
  return [...groups.entries()]
    .map(([kind, sectionItems]) => {
      const meta = SECTION_BY_KIND.get(kind);
      return { kind, title: meta?.title ?? kind, order: meta?.order ?? Number.MAX_SAFE_INTEGER, items: sectionItems };
    })
    .sort((left, right) => left.order - right.order);
}

function scoreMatch(item: ResultItem, query: string): number {
  const haystack = `${item.label} ${item.subtitle ?? ''}`.toLowerCase();
  const labelLower = item.label.toLowerCase();
  if (labelLower === query) return 1000;
  if (labelLower.startsWith(query)) return 500;
  if (labelLower.includes(query)) return 100;
  if (haystack.includes(query)) return 10;
  return 0;
}
