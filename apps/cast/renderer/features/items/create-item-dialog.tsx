import { useEffect, useMemo, useRef, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import type { ItemType, LyricBlankSlideMode, PlaylistRow } from '@lumacast/composition';
import { getPlaylistEntryItemRef } from '@lumacast/composition';
import { Button, Select, Modal, Field } from '@lumacast/ui';
import { FieldInput } from '../../components/form/field';
import { useCast } from '../../contexts/app-context';
import { useProjectContent } from '../../contexts/use-project-content';
import { useNavigation } from '../../contexts/navigation-context';
import { useLyricEditor } from './lyric-editor';
import { LyricBlankSlidesField } from './lyric-blank-slides-menu';

interface CreateItemDialogProps {
  isOpen: boolean;
  type: ItemType;
  onClose: () => void;
}

interface SelectOption {
  value: string;
  label: string;
}

// #219 item-model refactor decision D9: there is no group tier any more, so
// "where in the playlist" collapses to a position within that playlist's own
// flat row list — one option per existing row (insert before it) plus a
// trailing "end of playlist" option, built straight from the same rows the
// playlist panel renders.
function buildPositionOptions(rows: PlaylistRow[], resolveItemRef: ReturnType<typeof useProjectContent>['resolveItemRef']): SelectOption[] {
  const options = rows.map((row, index) => ({
    value: String(index),
    label: row.kind === 'separator'
      ? `Before separator "${row.label}"`
      : `Before "${resolveItemRef(getPlaylistEntryItemRef(row))?.title ?? 'item'}"`,
  }));
  options.push({ value: String(rows.length), label: 'At the end' });
  return options;
}

export function CreateItemDialog({ isOpen, type, onClose }: CreateItemDialogProps) {
  const { snapshot } = useCast();
  const { presentationThemes, lyricThemes, resolveItemRef } = useProjectContent();
  const { createItem } = useNavigation();
  const { open: openLyricEditor } = useLyricEditor();

  const [name, setName] = useState('');
  const [themeId, setThemeId] = useState<string>('');
  const [blankSlideMode, setBlankSlideMode] = useState<LyricBlankSlideMode>('none');
  const [playlistId, setPlaylistId] = useState<string>('');
  const [position, setPosition] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Reset form whenever the dialog reopens.
  useEffect(() => {
    if (!isOpen) return;
    setName('');
    setThemeId('');
    setBlankSlideMode('none');
    setPlaylistId('');
    setPosition('');
    setBusy(false);
    // Focus after the Dialog content takes focus on mount.
    const handle = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(handle);
  }, [isOpen]);

  const compatibleThemes = type === 'presentation' ? presentationThemes : lyricThemes;

  const playlistOptions = useMemo(() => (snapshot?.playlists ?? []).map((playlist) => ({
    value: playlist.id,
    label: playlist.name,
  })), [snapshot]);

  const selectedPlaylistRows = useMemo(() => {
    if (!playlistId || !snapshot) return [];
    return snapshot.playlistEntries
      .filter((row) => row.playlistId === playlistId)
      .slice()
      .sort((left, right) => left.order - right.order);
  }, [playlistId, snapshot]);

  const positionOptions = useMemo(
    () => buildPositionOptions(selectedPlaylistRows, resolveItemRef),
    [selectedPlaylistRows, resolveItemRef],
  );

  function handlePlaylistChange(nextPlaylistId: string) {
    setPlaylistId(nextPlaylistId);
    setPosition('');
  }

  async function handleCreate({ thenOpenEditor = false }: { thenOpenEditor?: boolean } = {}) {
    if (busy) return;
    setBusy(true);
    try {
      await createItem({
        type,
        name,
        themeId: themeId ? (themeId as Id) : undefined,
        ...(type === 'lyric' && blankSlideMode !== 'none' ? { blankSlideMode } : {}),
        playlistId: playlistId ? (playlistId as Id) : undefined,
        position: playlistId && position ? Number(position) : undefined,
      });
      onClose();
      if (thenOpenEditor) openLyricEditor();
    } catch {
      setBusy(false);
    }
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault();
      void handleCreate();
    }
  }

  if (!isOpen) return null;

  const title = type === 'lyric' ? 'New lyric' : 'New presentation';
  const placeholder = type === 'lyric' ? 'New Lyric' : 'New Presentation';

  return (
    <Modal
      open
      onClose={onClose}

      size="md"
      className="max-w-md"

    ><Modal.Header><Modal.Title>{title}</Modal.Title></Modal.Header>
      <div data-ui-region="create-item-dialog" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        <FieldInput
          label="Name"
          value={name}
          onChange={setName}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          disabled={busy}
          inputRef={inputRef}
        />
        {compatibleThemes.length > 0 ? (
          <Field>
            <Field.Label>Theme</Field.Label>
            <Select
              value={themeId}
              onValueChange={setThemeId}
            >
              {[{ value: "", label: 'No theme' }, ...compatibleThemes.map((theme) => ({ value: theme.id, label: theme.name }))].map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
            </Select>
          </Field>
        ) : null}
        {type === 'lyric' ? (
          <LyricBlankSlidesField value={blankSlideMode} onChange={setBlankSlideMode} />
        ) : null}
        {playlistOptions.length > 0 ? (
          <Field>
            <Field.Label>Add to playlist</Field.Label>
            <Select
              value={playlistId}
              onValueChange={handlePlaylistChange}
            >
              {[{ value: "", label: "Don't add to a playlist" }, ...playlistOptions].map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
            </Select>
          </Field>
        ) : null}
        {playlistId && positionOptions.length > 0 ? (
          <Field>
            <Field.Label>Position</Field.Label>
            <Select
              value={position || String(selectedPlaylistRows.length)}
              onValueChange={setPosition}
            >
              {positionOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
            </Select>
          </Field>
        ) : null}
      </div>
          <Modal.Footer>{(
        <div className="flex w-full items-center justify-between gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>Close</Button>
          {type === 'lyric' ? (
            <div className="flex items-center gap-2">
              <Button variant="success" onClick={() => handleCreate()} disabled={busy}>
                {busy ? 'Saving…' : 'Save'}
              </Button>
              <Button variant="success" onClick={() => handleCreate({ thenOpenEditor: true })} disabled={busy}>
                {busy ? 'Saving…' : 'Save and edit'}
              </Button>
            </div>
          ) : (
            <Button variant="success" onClick={() => handleCreate()} disabled={busy}>
              {busy ? 'Creating…' : 'New'}
            </Button>
          )}
        </div>
      )}</Modal.Footer>
    </Modal>
  );
}
