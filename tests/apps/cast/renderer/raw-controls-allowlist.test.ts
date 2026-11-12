import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// Design-system guard: raw <button>/<input>/<textarea> are only allowed where
// @lumacast/ui has no equivalent (structural row/tile/drop-zone buttons that
// host nested controls or custom layout, hidden file/checkbox inputs, the chat
// composer textarea pending a bare Textarea variant). New raw controls must use
// @lumacast/ui, or be added here with a reason.
const ROOT = join(__dirname, '../../../../apps/cast/renderer');
const ALLOWED: Record<string, string> = {
  'application/command-palette.tsx': 'palette search field and result rows (custom listbox layout)',
  'components/display/selectable-row.tsx': 'SelectableRow primitive: row-shaped button',
  'components/feedback/error-boundary.tsx': 'class component fallback, must not depend on app providers',
  'components/form/doc-sortable-block.tsx': 'auto-growing block textarea of the document editor',
  'components/form/field.tsx': 'FieldTextarea adapter (ui Textarea lacks onBlur-commit parity)',
  'components/form/file-trigger.tsx': 'hidden native file input',
  'components/icon-group/icon-group-item.tsx': 'icon group radio-like item',
  'components/layout/panel.tsx': 'panel header collapse trigger',
  'components/overlays/upload-media-dialog.tsx': 'drop-zone button',
  'features/agent/chat/agent-chat-composer.tsx': 'composer textarea inside a bordered focus-within container (needs bare Textarea)',
  'features/agent/chat/agent-chat-markdown.tsx': 'disabled task-list checkbox in rendered Markdown',
  'features/assets/themes/create-theme-drop-zone.tsx': 'drop-zone button',
  'features/items/advanced-disclosure.tsx': 'disclosure header with custom layout',
  'features/items/create-item-drop-zone.tsx': 'drop-zone button',
  'features/items/slide-tag-manager.tsx': 'tag row hosting nested controls',
  'features/observability/log-viewer-section.tsx': 'session list rows',
  'features/playback/audio-sync-editor.tsx': 'marker chips and bind-item picker trigger',
  'features/playback/audio-waveform-track.tsx': 'marker flags positioned on the waveform',
  'features/workbench/app-toolbar.tsx': 'window chrome control',
  'features/workbench/inline-menu-bar.tsx': 'menu bar trigger',
  'features/workbench/overflow-view-menu.tsx': 'menu trigger',
  'screens/item-editor/item-picker-option.tsx': 'rich picker option row',
  'screens/item-editor/item-picker.tsx': 'picker trigger and search field',
  'screens/macro-editor/canvas-cue-card.tsx': 'cue card tile',
  'screens/macro-editor/triggers-inspector.tsx': 'trigger row',
  'screens/settings/agent-connections.tsx': 'sr-only checkbox peer for a custom model row toggle',
  'screens/theme-editor/theme-family-section.tsx': 'family tile',
};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return path.endsWith('.tsx') ? [path] : [];
  });
}

describe('raw form controls in cast renderer', () => {
  it('only occur in the documented allowlist', () => {
    const offenders: string[] = [];
    for (const file of files(ROOT)) {
      const code = readFileSync(file, 'utf8').split('\n').filter((line) => !/^\s*(\/\/|\*|\{\/\*)/.test(line) && !line.includes('// ')).join('\n');
      if (!/<(button|input|textarea)\b/.test(code)) continue;
      const rel = relative(ROOT, file);
      if (!(rel in ALLOWED)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  it('has no stale allowlist entries', () => {
    const stale = Object.keys(ALLOWED).filter((rel) => !/<(button|input|textarea)\b/.test(readFileSync(join(ROOT, rel), 'utf8')));
    expect(stale).toEqual([]);
  });
});
