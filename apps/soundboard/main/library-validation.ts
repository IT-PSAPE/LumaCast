import {
  AUDIO_EXTENSIONS,
  defaultPlaybackSettings,
  type SoundPlaybackSettings,
  type SoundShortcut,
} from '../shared/desktop-api';

const KEY_CODES = /^(?:Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Numpad[0-9]|Space|Enter|Escape|Tab|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Arrow(?:Up|Down|Left|Right)|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Backquote|Comma|Period|Slash|Numpad(?:Add|Subtract|Multiply|Divide|Decimal|Enter|Equal|ParenLeft|ParenRight)|Intl(?:Backslash|Ro|Yen)|ContextMenu|PrintScreen|ScrollLock|Pause)$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 100;
}

function validShortcut(value: unknown): value is SoundShortcut {
  return isRecord(value) &&
    Object.keys(value).length === 5 && Object.keys(value).every((key) => ['code', 'ctrl', 'alt', 'shift', 'meta'].includes(key)) &&
    typeof value.code === 'string' && KEY_CODES.test(value.code) &&
    typeof value.ctrl === 'boolean' && typeof value.alt === 'boolean' &&
    typeof value.shift === 'boolean' && typeof value.meta === 'boolean';
}

export function parsePlayback(value: unknown): SoundPlaybackSettings {
  if (!isRecord(value) || Object.keys(value).length !== 4 || Object.keys(value).some((key) => !['startTime', 'endTime', 'loop', 'shortcut'].includes(key)) ||
      typeof value.startTime !== 'number' || !Number.isFinite(value.startTime) || value.startTime < 0 ||
      !(value.endTime === null || (typeof value.endTime === 'number' && Number.isFinite(value.endTime) && value.endTime > value.startTime)) ||
      typeof value.loop !== 'boolean' || !(value.shortcut === null || validShortcut(value.shortcut))) {
    throw new Error('Sound library contains invalid playback settings.');
  }
  return {
    startTime: value.startTime,
    endTime: value.endTime,
    loop: value.loop,
    shortcut: value.shortcut === null ? null : { ...value.shortcut },
  };
}

export function shortcutKey(value: SoundShortcut): string {
  return `${value.code}|${Number(value.ctrl)}|${Number(value.alt)}|${Number(value.shift)}|${Number(value.meta)}`;
}

export { AUDIO_EXTENSIONS, defaultPlaybackSettings };
