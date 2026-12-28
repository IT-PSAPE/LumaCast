import { useEffect, useMemo, useRef, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import type { PlaylistRow } from '@lumacast/composition';
import { getPlaylistEntryItemRef } from '@lumacast/composition';
import { Button, Select, Modal, Field } from '@lumacast/ui';
import { FieldInput } from '../../components/form/field';
import { useCast } from '../../contexts/app-context';
import { useUnsavedWork } from '../../contexts/use-project-switch';
import { useProjectContent } from '../../contexts/use-project-content';
import { useNavigationActions } from '../../contexts/navigation-context';

interface CreateItemDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

export interface SelectOption {
  value: string;
  label: string;
}

// #219 item-model refactor decision D9: there is no group tier any more, so
// "where in the playlist" collapses to a position within that playlist's own
// flat row list — one option per existing row (insert before it) plus a
// trailing "end of playlist" option, built straight from the same rows the
// playlist panel renders.
export function buildPositionOptions(rows: PlaylistRow[], resolveItemRef: ReturnType<typeof useProjectContent>['resolveItemRef']): SelectOption[] {
  const options = rows.map((row, index) => ({
    value: String(index),
    label: row.kind === 'separator'
      ? `Before separator "${row.label}"`
      : `Before "${resolveItemRef(getPlaylistEntryItemRef(row))?.title ?? 'item'}"`,
  }));
  options.push({ value: String(rows.length), label: 'At the end' });
  return options;
}

export function CreateItemDialog({ isOpen, onClose }: CreateItemDialogProps) {
  const { snapshot } = useCast();
  const { presentationThemes, resolveItemRef } = useProjectContent();
  const { createItem } = useNavigationActions();

  const [name, setName] = useState('');
  const [themeId, setThemeId] = useState<string>('');
  const [playlistId, setPlaylistId] = useState<string>('');
  const [position, setPosition] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  useUnsavedWork(isOpen && name !== '');

  // Reset form whenever the dialog reopens.
  useEffect(() => {
    if (!isOpen) return;
    setName('');
    setThemeId('');
    setPlaylistId('');
    setPosition('');
    setBusy(false);
    // Focus after the Dialog content takes focus on mount.
    const handle = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(handle);
  }, [isOpen]);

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

  async function handleCreate() {
    if (busy) return;
    setBusy(true);
    try {
      await createItem({
        type: 'presentation',
        name,
        themeId: themeId ? (themeId as Id) : undefined,
        playlistId: playlistId ? (playlistId as Id) : undefined,
        position: playlistId && position ? Number(position) : undefined,
      });
      onClose();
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

  return (
    <Modal
      open
      onClose={onClose}

      size="md"
      className="max-w-md"

    ><Modal.Header><Modal.Title>New presentation</Modal.Title></Modal.Header>
      <div data-ui-region="create-item-dialog" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        <FieldInput
          label="Name"
          value={name}
          onChange={setName}
          onKeyDown={handleKeyDown}
          placeholder="New Presentation"
          disabled={busy}
          inputRef={inputRef}
        />
        {presentationThemes.length > 0 ? (
          <Field>
            <Field.Label>Theme</Field.Label>
            <Select
              value={themeId}
              onValueChange={setThemeId}
            >
              {[{ value: "", label: 'No theme' }, ...presentationThemes.map((theme) => ({ value: theme.id, label: theme.name }))].map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
            </Select>
          </Field>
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
          <Button variant="primary" onClick={() => handleCreate()} disabled={busy}>
            {busy ? 'Creating…' : 'New'}
          </Button>
        </div>
      )}</Modal.Footer>
    </Modal>
  );
}
