// The app's single toolbar: title/dirty on the left, document/import/look
// controls in the centre, export on the right. Every sub-control here is
// single-use, so each stays a local function in this one file rather than
// being split into separate wrapper-component files.
import { useEffect, useRef, useState } from 'react';
import { CaretDown, Playlist, ArrowUUpRight, FloppyDisk, SlidersHorizontal, ArrowUUpLeft } from '@phosphor-icons/react';
import {
  DropdownMenu, Field, Label, Modal, Popover, PointContextMenu, Button, Select, TextField, Tile, Toolbar,
  usePointContextMenu, type MenuEntry,
} from '@lumacast/ui';
import type { CueFileFormat } from '../../shared/desktop-api';
import { COMPOSITION_PRESETS, FRAME_RATES, type FrameRate } from '../../shared/project';
import { THEME_PRESETS } from '../../shared/theme-presets';
import { useChordStore } from '../store';
import { ExportDialog } from '../features/export';
import { importAudio, importBackground, importLyrics } from './media-import';
import {
  closeCueFormatChooser, closeExportDialog, openExportDialog, useShellUiState,
} from './shell-ui-state';

function TitleControl() {
  const title = useChordStore((s) => s.document.project.title);
  const dirty = useChordStore((s) => s.dirty);
  const setTitle = useChordStore((s) => s.setTitle);
  const [editing, setEditing] = useState(false);
  const fieldRef = useRef<HTMLDivElement | null>(null);

  // Entering edit mode is the user's own action, so focus follows it.
  useEffect(() => {
    if (editing) fieldRef.current?.querySelector('input')?.focus();
  }, [editing]);

  if (editing) {
    // Blur bubbles: the field commits (or reverts on Escape) first, then this
    // leaves edit mode.
    return (
      <div ref={fieldRef} className="w-40" onBlur={() => setEditing(false)}>
        <Field labelPlacement="hidden">
          <Field.Label>Project title</Field.Label>
          <TextField
            size="sm"
            aria-label="Project title"
            value={title}
            commitOn="blur"
            onValueChange={(value) => {
              const next = value.trim();
              if (next && next !== title) setTitle(next);
            }}
          />
        </Field>
      </div>
    );
  }

  return (
    <Button variant="ghost" size="md" onClick={() => setEditing(true)}>
      <span className="text-label-md max-w-40 truncate text-primary">{title}</span>
      {dirty ? <span aria-label="Unsaved changes" className="size-1.5 shrink-0 rounded-full bg-brand" /> : null}
    </Button>
  );
}

function SaveControl({ onSave }: { onSave: () => void }) {
  return (
    <Toolbar.Button icon label="Save" onClick={onSave}>
      <FloppyDisk size={16} />
    </Toolbar.Button>
  );
}

// Used once per project, so one menu instead of three buttons. New and Open
// are not in the bar: they live in the File menu (Cmd+N / Cmd+O).
const IMPORT_ENTRIES: MenuEntry[] = [
  { id: 'audio', label: 'Audio…', onSelect: () => void importAudio() },
  { id: 'lyrics', label: 'Lyrics…', onSelect: () => void importLyrics() },
  { id: 'background', label: 'Background…', onSelect: () => void importBackground() },
];

function ImportMenu() {
  return (
    <DropdownMenu
      entries={IMPORT_ENTRIES}
      trigger={(
        <Button>
          Import… <CaretDown size={12} />
        </Button>
      )}
    />
  );
}

const COMPOSITION_OPTIONS = [
  ...COMPOSITION_PRESETS.map((preset) => ({ value: preset.id, label: preset.label })),
  { value: 'custom', label: 'Custom…' },
];

const FPS_OPTIONS = FRAME_RATES.map((fps) => ({ value: String(fps), label: `${fps} fps` }));

function CompositionFields() {
  const composition = useChordStore((s) => s.document.project.composition);
  const setComposition = useChordStore((s) => s.setComposition);
  const activePreset = COMPOSITION_PRESETS.find(
    (preset) => preset.size.width === composition.width && preset.size.height === composition.height,
  );

  return (
    <div className="flex flex-col gap-2">
      <Field>
        <Field.Label>Composition</Field.Label>
        <Select
          value={activePreset?.id ?? 'custom'}
          onValueChange={(value) => {
            const preset = COMPOSITION_PRESETS.find((p) => p.id === value);
            if (preset) setComposition({ width: preset.size.width, height: preset.size.height });
          }}
        >
          {COMPOSITION_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
        </Select>
      </Field>
      <Field>
        <Field.Label>Frame rate</Field.Label>
        <Select
          value={String(composition.fps)}
          onValueChange={(value) => setComposition({ fps: Number(value) as FrameRate })}
        >
          {FPS_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
        </Select>
      </Field>
    </div>
  );
}

// Composition, frame rate and theme preset are set once per project; they
// share one popover rather than three always-visible controls.
function ProjectSettingsPopover() {
  const presetId = useChordStore((s) => s.document.project.theme.presetId);
  const applyPreset = useChordStore((s) => s.applyPreset);
  const [open, setOpen] = useState(false);
  const current = THEME_PRESETS.find((preset) => preset.id === presetId);

  return (
    <>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger render={<Button variant="ghost" label="Project settings">
          <SlidersHorizontal size={14} />
          <span>Project</span>
          <CaretDown size={12} />
        </Button>} />
        <Popover.Content placement="bottom-start" offset={6} className="flex w-64 flex-col gap-3">
        <CompositionFields />
        <div role="group" aria-label={`Theme preset, ${current?.label ?? 'Custom'}`} className="grid grid-cols-3 gap-1">
          {THEME_PRESETS.map((preset) => (
            <Tile key={preset.id} selected={presetId === preset.id} aria-label={preset.label} onClick={() => applyPreset(preset.id)}>
              <Tile.Media aspect="3 / 1">
                <Label.sm weight="strong" className="flex size-full items-center justify-center" style={{ backgroundColor: preset.swatch.background, color: preset.swatch.text }}>Aa</Label.sm>
              </Tile.Media>
              <Tile.Caption>{preset.label}</Tile.Caption>
            </Tile>
          ))}
        </div>
        </Popover.Content>
      </Popover.Root>
    </>
  );
}

function HistoryControls() {
  const canUndo = useChordStore((s) => s.canUndo);
  const canRedo = useChordStore((s) => s.canRedo);
  const undo = useChordStore((s) => s.undo);
  const redo = useChordStore((s) => s.redo);

  return (
    <>
      <Toolbar.Button icon label="Undo" disabled={!canUndo} onClick={undo}>
        <ArrowUUpLeft size={16} />
      </Toolbar.Button>
      <Toolbar.Button icon label="Redo" disabled={!canRedo} onClick={redo}>
        <ArrowUUpRight size={16} />
      </Toolbar.Button>
    </>
  );
}

const CUE_FILE_FORMATS: Array<{ value: CueFileFormat; label: string }> = [
  { value: 'csv', label: 'Export CSV' },
  { value: 'lrc', label: 'Export LRC' },
  { value: 'srt', label: 'Export SRT' },
];

function LyricsExportMenu() {
  const exportCueFile = useChordStore((s) => s.exportCueFile);
  const menu = usePointContextMenu();
  const entries: MenuEntry[] = CUE_FILE_FORMATS.map((format) => ({
    id: format.value,
    label: format.label,
    onSelect: () => void exportCueFile(format.value),
  }));

  return (
    <>
      <Button
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          menu.show({ clientX: rect.left, clientY: rect.bottom + 4, preventDefault() {} });
        }}
      >
        Lyrics <CaretDown size={12} />
      </Button>
      <PointContextMenu open={menu.open} position={menu.position} entries={entries} label="Export lyrics" onClose={menu.close} />
    </>
  );
}

/** Handles the native "Export Cues…" menu command, which has no submenu of its own. */
function CueFormatChooserDialog() {
  const open = useShellUiState((s) => s.cueFormatChooserOpen);
  const exportCueFile = useChordStore((s) => s.exportCueFile);

  return (
    <Modal open={open} onClose={closeCueFormatChooser}  size="sm"><Modal.Header><Modal.Title>Export lyrics</Modal.Title></Modal.Header>
      <div className="flex flex-col gap-2 p-4">
        {CUE_FILE_FORMATS.map((format) => (
          <Button
            key={format.value}
            onClick={() => {
              void exportCueFile(format.value);
              closeCueFormatChooser();
            }}
          >
            <Playlist size={14} /> {format.label}
          </Button>
        ))}
      </div>
    </Modal>
  );
}

export function TopBar({ onSave }: { onSave: () => void }) {
  const isEmpty = useChordStore((s) => s.document.project.cues.length === 0 && s.document.project.audio === null);
  const exportDialogOpen = useShellUiState((s) => s.exportDialogOpen);

  return (
    <Toolbar size="md" variant="bordered" label="Project">
      <Toolbar.Start>
        <TitleControl />
      </Toolbar.Start>

      <Toolbar.Center>
        <Toolbar.Group label="Document"><SaveControl onSave={onSave} /></Toolbar.Group>
        <Toolbar.Group label="History"><HistoryControls /></Toolbar.Group>
      </Toolbar.Center>

      <Toolbar.End>
        <ImportMenu />
        <ProjectSettingsPopover />
        <LyricsExportMenu />
        <Button variant="primary" disabled={isEmpty} onClick={openExportDialog}>
          Export
        </Button>
      </Toolbar.End>

      <ExportDialog open={exportDialogOpen} onClose={closeExportDialog} />
      <CueFormatChooserDialog />
    </Toolbar>
  );
}
