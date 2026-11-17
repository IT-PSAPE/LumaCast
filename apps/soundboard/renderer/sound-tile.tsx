import { createContext, memo, use, useEffect, type KeyboardEvent, type ReactNode } from "react";
import { AudioLines, CircleStop, Ellipsis, Pause, Play, Repeat } from "lucide-react";
import { Banner, Checkbox, ContextMenu, DropdownMenu, RangeSlider, Button, StatusDot, useContextMenuTrigger, type MenuEntry } from "@lumacast/ui";
import { defaultPlaybackSettings, type Sound, type SoundPlaybackSettings } from "../shared/desktop-api";
import { useBoardController } from "./board-controller";
import { isTextEntryTarget, shortcutLabel, useShortcutRecording } from "./sound-shortcuts";
import { useSoundPlayer } from "./use-sound-player";
import { MIN_RANGE, useSoundRange } from "./use-sound-range";

type SoundTileProps = { sound: Sound; index: number };

type SoundTileContextValue = {
  state: {
    sound: Sound; index: number; busy: boolean; recording: boolean;
    settings: SoundPlaybackSettings; shortcutText: string | null;
    playing: boolean; current: number; duration: number; error: string; canPlay: boolean;
    range: [number, number]; trackMax: number; canEdit: boolean; trimmed: boolean;
  };
  actions: {
    prepare: () => void; toggle: () => void; stop: () => void; seek: (value: number) => void; readPlayhead: () => number;
    changeRange: (range: [number, number]) => void; commitRange: (range: [number, number]) => void; cancelRangePreview: () => void;
    markIn: () => void; markOut: () => void; resetRange: () => void;
    changeLoop: (loop: boolean) => void; clearShortcut: () => void; setRecording: (recording: boolean) => void;
  };
};
const SoundTileContext = createContext<SoundTileContextValue | null>(null);
function useSoundTile() {
  const value = use(SoundTileContext);
  if (!value) throw new Error("Sound tile parts require a sound tile provider.");
  return value;
}

// The sound's resource and edit lifetimes live above its composed UI parts.
// Context exposes the product state/actions, without audio elements or refs.
// Board-level state (busy, selection, handlers) is read from the board controller.
function SoundTileProvider({ sound, index, children }: SoundTileProps & { children: ReactNode }) {
  const { state: { busy, recordingShortcutId, audioFactory, probeDuration }, actions: { updateSound, setRecordingShortcutId, registerTile } } = useBoardController();
  const recording = recordingShortcutId === sound.id;
  const onRecordingChange = (isRecording: boolean) => setRecordingShortcutId(isRecording ? sound.id : null);
  const settings = sound.playback ?? defaultPlaybackSettings();
  const player = useSoundPlayer({ sound, settings, busy, audioFactory, probeDuration });
  const range = useSoundRange({ soundId: sound.id, settings, duration: player.duration, readPlayhead: player.readPlayhead, save: updateSound });
  useShortcutRecording({ soundId: sound.id, recording, onRecordingChange, save: updateSound });
  useEffect(() => {
    registerTile(sound.id, { stop: player.stop, suspendForRemoval: player.suspendForRemoval, prepare: player.prepare, toggle: player.toggle });
    return () => registerTile(sound.id, null);
  }, [registerTile, sound.id, player.stop, player.suspendForRemoval, player.prepare, player.toggle]);

  const value: SoundTileContextValue = {
    state: {
      sound, index, busy, recording, settings, shortcutText: settings.shortcut ? shortcutLabel(settings.shortcut) : null,
      playing: player.playing, current: player.current, duration: player.duration, error: player.error, canPlay: player.canPlay,
      range: range.range, trackMax: range.trackMax, canEdit: range.canEdit, trimmed: range.trimmed,
    },
    actions: {
      prepare: player.prepare, toggle: player.toggle, stop: player.stop, seek: player.seek, readPlayhead: player.readPlayhead,
      changeRange: range.change, commitRange: (next) => { void range.commit(next); }, cancelRangePreview: range.cancelPreview,
      markIn: range.markIn, markOut: range.markOut, resetRange: range.reset,
      changeLoop: (loop) => { void updateSound(sound.id, { loop }); },
      clearShortcut: () => { void updateSound(sound.id, { shortcut: null }); },
      setRecording: onRecordingChange,
    },
  };
  return <SoundTileContext value={value}>{children}</SoundTileContext>;
}

export const SoundTile = memo(function SoundTile({ sound, index }: SoundTileProps) {
  const { state: { selectedSoundIds }, actions: { removeSound } } = useBoardController();
  const selected = selectedSoundIds.has(sound.id);
  const remove = () => removeSound(sound);
  return <ContextMenu.Root>
    <SoundTileProvider sound={sound} index={index}>
      <SoundTileFrame onRemove={remove}>
        <SoundTileHeader onRemove={remove} />
        <SoundTileRange />
        <SoundTileTransport />
        <SoundTileFeedback />
      </SoundTileFrame>
      <ContextMenu.Portal><ContextMenu.Menu aria-label={`Actions for ${sound.name}`}>
        <ContextMenu.Item variant="destructive" onSelect={remove}>{selected ? "Remove selected sounds" : "Remove sound"}</ContextMenu.Item>
      </ContextMenu.Menu></ContextMenu.Portal>
    </SoundTileProvider>
  </ContextMenu.Root>;
});

const hasSelectionModifier = (event: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => event.shiftKey || event.metaKey || event.ctrlKey;
const modifiersOf = (event: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => ({ shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey });

function SoundTileFrame({ onRemove, children }: { onRemove: () => void; children: ReactNode }) {
  const { state: { sound, index, playing }, actions } = useSoundTile();
  const { state: { selectedSoundIds }, actions: { selectSound, targetSoundForMenu } } = useBoardController();
  const selected = selectedSoundIds.has(sound.id);
  const { ref: triggerRef, ...triggerHandlers } = useContextMenuTrigger({ onDelete: onRemove });
  const onCardKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // React portal events bubble here too; only keys from inside the card count.
    if (event.defaultPrevented || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
    if (!event.currentTarget.contains(event.target as Node) || isTextEntryTarget(event.target)) return;
    // With the tile itself focused, Space/Enter play or pause and Escape stops it.
    if (event.target === event.currentTarget && (event.code === "Space" || event.code === "Enter")) { event.preventDefault(); actions.toggle(); }
    else if (event.target === event.currentTarget && event.code === "Escape" && playing) { event.preventDefault(); actions.stop(); }
    else if (event.code === "KeyI") { event.preventDefault(); actions.markIn(); }
    else if (event.code === "KeyO") { event.preventDefault(); actions.markOut(); }
    else if ((event.code === "ArrowLeft" || event.code === "ArrowRight") && (event.target as Element).closest("[data-transport]")) {
      event.preventDefault();
      actions.seek(actions.readPlayhead() + (event.code === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 5 : 1));
    }
  };

  // The card is the keyboard target for transport keys (Space/Enter/Escape, I/O, arrows) and the focus
  // anchor restored after a removal or undo, so it is deliberately focusable and key-handling. Its
  // controls are real buttons, so nothing is mouse-only; role="group" keeps the nested controls exposed.
  /* eslint-disable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex */
  return <article
    {...triggerHandlers} ref={triggerRef} role="group" tabIndex={0} data-sound-id={sound.id}
    data-multi-selected={selected ? "true" : undefined} data-playing={playing ? "true" : undefined}
    aria-label={`Sound ${sound.name}${selected ? ", selected for group actions" : ""}`}
    className={`sound-card group ${playing ? "is-playing" : ""} ${selected ? "is-multi-selected" : ""}`}
    style={{ animationDelay: `${Math.min(index, 8) * 45}ms` }}
    onPointerEnter={actions.prepare} onFocus={actions.prepare}
    onContextMenuCapture={() => targetSoundForMenu(sound.id)} onTouchStartCapture={() => targetSoundForMenu(sound.id)}
    onKeyDownCapture={(event) => {
      if (event.target instanceof Element && event.target.closest("[data-sound-selection]") && (event.key === " " || event.key === "Enter") && hasSelectionModifier(event)) {
        selectSound(sound.id, modifiersOf(event));
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) targetSoundForMenu(sound.id);
    }}
    onClickCapture={(event) => {
      if (!hasSelectionModifier(event)) return;
      selectSound(sound.id, modifiersOf(event));
      event.preventDefault();
      event.stopPropagation();
    }}
    onKeyDown={(event) => { triggerHandlers.onKeyDown?.(event); onCardKeyDown(event); }}
  >
    {children}
  </article>;
  /* eslint-enable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex */
}

const reveal = "opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100";

function SoundTileHeader({ onRemove }: { onRemove: () => void }) {
  const { state: { sound, busy, recording, settings, shortcutText, canEdit, trimmed, playing }, actions } = useSoundTile();
  const { state: { selectedSoundIds }, actions: { toggleSoundSelection } } = useBoardController();
  const selected = selectedSoundIds.has(sound.id);
  const menuEntries: MenuEntry[] = [
    { id: "in", label: "Set in at playhead", shortcut: "I", onSelect: actions.markIn, disabled: !canEdit },
    { id: "out", label: "Set out at playhead", shortcut: "O", onSelect: actions.markOut, disabled: !canEdit },
    { id: "reset", label: "Reset range", onSelect: actions.resetRange, disabled: !canEdit || !trimmed },
    { separator: true },
    { id: "loop", label: "Loop range", checked: settings.loop, onSelect: () => actions.changeLoop(!settings.loop), disabled: busy },
    { separator: true },
    { id: "record", label: recording ? "Cancel shortcut recording" : shortcutText ? `Change shortcut (${shortcutText})` : "Record shortcut", onSelect: () => actions.setRecording(!recording), disabled: busy },
    { id: "clear", label: "Clear shortcut", onSelect: actions.clearShortcut, disabled: busy || !settings.shortcut },
    { separator: true },
    { id: "remove", label: selected ? "Remove selected sounds" : "Remove sound", danger: true, onSelect: onRemove, disabled: busy },
  ];
  return <div className="card-head">
    <Checkbox label={`Select sound ${sound.name}`} hideLabel data-sound-selection="" className="shrink-0" checked={selected} disabled={busy} onCheckedChange={(checked) => toggleSoundSelection(sound.id, checked)} />
    <div className="sound-art"><AudioLines size={16} /></div>
    <div className="sound-copy"><h2 title={sound.name}>{sound.name}</h2><p>{recording
      ? <Button size="xs" variant="success" label={`Cancel shortcut recording for ${sound.name}`} onClick={() => actions.setRecording(false)}>Press a key · Esc</Button>
      : <>{playing && <StatusDot tone="success" />} {audioType(sound.fileName)}{shortcutText && <> · <kbd>{shortcutText}</kbd></>}</>}<span role="status" className="sr-only">{playing ? "Playing" : ""}</span></p></div>
    <DropdownMenu align="end" entries={menuEntries} trigger={<Button.Icon label={`More actions for ${sound.name}`} variant="ghost" size="sm"><Ellipsis /></Button.Icon>} />
  </div>;
}

function SoundTileRange() {
  const { state: { sound, busy, settings, range, trackMax, canEdit, current, duration }, actions } = useSoundTile();
  return <>
    <div className="range-row">
      <div className="relative h-6 min-w-0 flex-1">
        <RangeSlider className="absolute inset-0" size="sm" startLabel={`Start of ${sound.name}`} endLabel={`End of ${sound.name}`} min={0} max={trackMax} step={0.01} minRange={MIN_RANGE} value={range} disabled={!canEdit} formatValue={formatTimestamp} onValueChange={actions.changeRange} onCommit={actions.commitRange} onCancel={actions.cancelRangePreview} onSeek={actions.seek} />
        {canEdit && Number.isFinite(current) && trackMax > 0 ? <span
          data-trim-playhead=""
          aria-hidden="true"
          className="pointer-events-none absolute left-0 top-1/2 z-0 h-4 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-current text-primary"
          style={{ left: `${Math.min(100, Math.max(0, current / trackMax * 100))}%` }}
        /> : null}
      </div>
      <Button.Icon size="sm" variant="ghost" pressed={settings.loop} label={`Loop ${sound.name}`} onClick={() => actions.changeLoop(!settings.loop)} disabled={busy}><Repeat /></Button.Icon>
    </div>
    <div className="time-row"><span>{formatTimestamp(range[0]) || "0:00"}</span><span>{formatTime(current)}</span><span>{duration > 0 ? formatTimestamp(range[1]) || "0:00" : "--:--"}</span></div>
  </>;
}

function SoundTileTransport() {
  const { state: { sound, busy, settings, playing, current, canPlay, canEdit }, actions } = useSoundTile();
  return <div className="card-controls">
    <Button.Icon data-transport="" variant="primary" size="xl" shape="pill" label={playing ? `Pause ${sound.name}` : current > settings.startTime ? `Resume ${sound.name}` : `Play ${sound.name}`} onClick={actions.toggle} disabled={busy || !canPlay}>{playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}</Button.Icon>
    <Button.Icon data-transport="" label={`Stop ${sound.name}`} variant="ghost" size="xl" onClick={actions.stop} disabled={busy || !playing && current === settings.startTime}><CircleStop /></Button.Icon>
    <div className={`mark-buttons ${reveal}`}>
      <Button size="xs" variant="ghost" label={`Set in for ${sound.name}`} onClick={actions.markIn} disabled={!canEdit}>Set in <kbd>I</kbd></Button>
      <Button size="xs" variant="ghost" label={`Set out for ${sound.name}`} onClick={actions.markOut} disabled={!canEdit}>Set out <kbd>O</kbd></Button>
    </div>
  </div>;
}

function SoundTileFeedback() {
  const { state: { error } } = useSoundTile();
  return error ? <Banner tone="error" size="sm" className="mt-2.5"><Banner.Content>{error}</Banner.Content></Banner> : null;
}

function formatTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  return `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, "0")}`;
}

function formatTimestamp(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  const totalMilliseconds = Math.round(seconds * 1000);
  const hours = Math.floor(totalMilliseconds / 3_600_000);
  const minutes = Math.floor(totalMilliseconds / 60_000) % 60;
  const wholeSeconds = Math.floor(totalMilliseconds / 1000) % 60;
  const milliseconds = totalMilliseconds % 1000;
  const fraction = milliseconds ? `.${milliseconds.toString().padStart(3, "0").replace(/0+$/, "")}` : "";
  const secondText = `${wholeSeconds.toString().padStart(2, "0")}${fraction}`;
  return hours > 0
    ? `${hours.toString().padStart(2, "0")}:${minutes.toString().padStart(2, "0")}:${secondText.padStart(2, "0")}`
    : `${minutes}:${secondText.padStart(2, "0")}`;
}

function audioType(fileName: string) {
  const extension = fileName.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toUpperCase();
  return extension && ["MP3", "WAV", "FLAC", "AAC", "OGG", "OPUS", "M4A"].includes(extension) ? `${extension} AUDIO` : "AUDIO FILE";
}
