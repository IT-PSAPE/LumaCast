import type { Id } from '@lumacast/kernel';
import type { LyricBlankSlideMode } from '@lumacast/composition';
import { ContextMenu, Field, MenuEntries, Select } from '@lumacast/ui';
import { useCast } from '../../contexts/app-context';
import { castApi } from '@renderer/runtime/cast-gateway';

const BLANK_SLIDE_OPTIONS: Array<{ value: LyricBlankSlideMode; label: string }> = [
  { value: 'none', label: 'None' },
  { value: 'start', label: 'At beginning' },
  { value: 'end', label: 'At end' },
  { value: 'both', label: 'Beginning and end' },
];

export function LyricBlankSlidesField({ value, onChange }: {
  value: LyricBlankSlideMode;
  onChange: (mode: LyricBlankSlideMode) => void;
}) {
  return <Field>
    <Field.Label>Blank slides</Field.Label>
    <Select
      value={value}
      onValueChange={(mode) => onChange(mode as LyricBlankSlideMode)}
    >
      {BLANK_SLIDE_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
    </Select>
  </Field>;
}

// Rows are ContextMenu parts, which render identically inside a context menu and a DropdownMenu.
export function LyricBlankSlidesMenu({ mode, onChange }: {
  mode: LyricBlankSlideMode;
  onChange: (mode: LyricBlankSlideMode) => void;
}) {
  return (
    <ContextMenu.Submenu label="Blank slides">
      <MenuEntries entries={BLANK_SLIDE_OPTIONS.map(({ value, label }) => ({
        id: value,
        label,
        checked: mode === value,
        onSelect: () => onChange(value),
      }))} />
    </ContextMenu.Submenu>
  );
}

// Item menus target their own lyric, independently of the current selection.
export function LyricItemBlankSlidesMenu({ lyricId }: { lyricId: Id }) {
  const { snapshot, mutatePatch, runOperation, setStatusText } = useCast();
  const mode = snapshot?.lyrics.find((lyric) => lyric.id === lyricId)?.blankSlideMode ?? 'none';

  async function updateMode(nextMode: LyricBlankSlideMode) {
    try {
      await runOperation('Updating blank slides...', async () => {
        await mutatePatch(() => castApi.setLyricBlankSlides({ lyricId, mode: nextMode }));
        setStatusText('Updated blank slides');
      });
    } catch (error) {
      setStatusText(error instanceof Error ? error.message : 'Failed to update blank slides.');
    }
  }

  return <LyricBlankSlidesMenu mode={mode} onChange={(nextMode) => { void updateMode(nextMode); }} />;
}
