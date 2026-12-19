import { useId, useMemo, type ReactNode } from 'react';
import type { Id } from '@lumacast/kernel';
import type { LyricBlankSlideMode } from '@lumacast/composition';
import { Checkbox, Field, Label, SegmentedControl, Select, TextField } from '@lumacast/ui';
import { MAX_LINES_PER_SLIDE, MIN_LINES_PER_SLIDE } from '../../utils/lyric-lines';
import { useCast } from '../../contexts/app-context';
import { useProjectContent } from '../../contexts/use-project-content';
import { buildPositionOptions } from './create-item-dialog';
import { blankSlideModeOf } from './use-lyric-editor-document';

const LINES_PER_SLIDE_OPTIONS = Array.from(
  { length: MAX_LINES_PER_SLIDE - MIN_LINES_PER_SLIDE + 1 },
  (_, index) => String(MIN_LINES_PER_SLIDE + index),
);

interface LyricEditorSettingsProps {
  isNew: boolean;
  disabled: boolean;
  name: string;
  namePlaceholder: string;
  onNameChange: (name: string) => void;
  themeId: string;
  onThemeChange: (themeId: string) => void;
  linesPerSlide: number;
  onLinesPerSlideChange: (lines: number) => void;
  blankSlideMode: LyricBlankSlideMode;
  onBlankSlideModeChange: (mode: LyricBlankSlideMode) => void;
  playlistId: string;
  onPlaylistChange: (playlistId: string) => void;
  position: string;
  onPositionChange: (position: string) => void;
}

function SettingsRow({ children }: { children: ReactNode }) {
  return <div className="flex flex-col border-t border-secondary px-4 py-2">{children}</div>;
}

export function LyricEditorSettings({
  isNew, disabled, name, namePlaceholder, onNameChange, themeId, onThemeChange,
  linesPerSlide, onLinesPerSlideChange, blankSlideMode, onBlankSlideModeChange,
  playlistId, onPlaylistChange, position, onPositionChange,
}: LyricEditorSettingsProps) {
  const { snapshot } = useCast();
  const { lyricThemes, resolveItemRef } = useProjectContent();
  const blankLabelId = useId();
  const linesLabelId = useId();

  const playlists = snapshot?.playlists ?? [];
  const playlistRows = useMemo(() => {
    if (!playlistId || !snapshot) return [];
    return snapshot.playlistEntries
      .filter((row) => row.playlistId === (playlistId as Id))
      .slice()
      .sort((left, right) => left.order - right.order);
  }, [playlistId, snapshot]);
  const positionOptions = useMemo(() => buildPositionOptions(playlistRows, resolveItemRef), [playlistRows, resolveItemRef]);

  const atStart = blankSlideMode === 'start' || blankSlideMode === 'both';
  const atEnd = blankSlideMode === 'end' || blankSlideMode === 'both';

  return (
    <>
      <SettingsRow>
        <Field disabled={disabled}>
          <Field.Label className="flex">Name</Field.Label>
          <TextField value={name} onValueChange={onNameChange} commitOn="change" placeholder={namePlaceholder} disabled={disabled} />
        </Field>
      </SettingsRow>
      {lyricThemes.length > 0 ? (
        <SettingsRow>
          <Field disabled={disabled}>
            <Field.Label className="flex">Theme</Field.Label>
            <Select value={themeId} onValueChange={onThemeChange} disabled={disabled}>
              {[{ id: '', name: 'No theme' }, ...lyricThemes].map((theme) => (
                <Select.Option key={theme.id} value={theme.id}>{theme.name}</Select.Option>
              ))}
            </Select>
          </Field>
        </SettingsRow>
      ) : null}
      <SettingsRow>
        <div className="flex flex-col gap-1">
          <Label.md id={linesLabelId} tone="secondary" className={disabled ? 'opacity-50' : undefined}>Lines per slide</Label.md>
          <SegmentedControl
            fill
            aria-labelledby={linesLabelId}
            value={String(linesPerSlide)}
            onValueChange={(value) => onLinesPerSlideChange(Number(value))}
          >
            {LINES_PER_SLIDE_OPTIONS.map((option) => (
              <SegmentedControl.Label key={option} value={option} disabled={disabled}>{option}</SegmentedControl.Label>
            ))}
          </SegmentedControl>
        </div>
      </SettingsRow>
      <SettingsRow>
        <div role="group" aria-labelledby={blankLabelId} className="flex flex-col gap-1">
          <Label.md id={blankLabelId} tone="secondary" className={disabled ? 'opacity-50' : undefined}>Blank slides</Label.md>
          <div className="flex h-6 items-center gap-6">
            <Checkbox
              label="At the start"
              checked={atStart}
              disabled={disabled}
              onCheckedChange={(checked) => onBlankSlideModeChange(blankSlideModeOf(checked, atEnd))}
            />
            <Checkbox
              label="At the end"
              checked={atEnd}
              disabled={disabled}
              onCheckedChange={(checked) => onBlankSlideModeChange(blankSlideModeOf(atStart, checked))}
            />
          </div>
        </div>
      </SettingsRow>
      {isNew && playlists.length > 0 ? (
        <SettingsRow>
          <div className="flex flex-col gap-2">
            <Field disabled={disabled}>
              <Field.Label className="flex">Add to playlist</Field.Label>
              <Select value={playlistId} onValueChange={onPlaylistChange} disabled={disabled}>
                {[{ id: '', name: "Don't add to a playlist" }, ...playlists].map((playlist) => (
                  <Select.Option key={playlist.id} value={playlist.id}>{playlist.name}</Select.Option>
                ))}
              </Select>
            </Field>
            {playlistId ? (
              <Field disabled={disabled}>
                <Field.Label className="flex">Position</Field.Label>
                <Select value={position || String(playlistRows.length)} onValueChange={onPositionChange} disabled={disabled}>
                  {positionOptions.map((option) => (
                    <Select.Option key={option.value} value={option.value}>{option.label}</Select.Option>
                  ))}
                </Select>
              </Field>
            ) : null}
          </div>
        </SettingsRow>
      ) : null}
    </>
  );
}
