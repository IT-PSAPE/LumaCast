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
  'components/form/doc-sortable-block.tsx': 'auto-growing block textarea of the document editor',
  'components/form/file-trigger.tsx': 'hidden native file input',
  'features/agent/chat/agent-chat-composer.tsx': 'composer textarea inside a bordered focus-within container (needs bare Textarea)',
  'features/agent/chat/agent-chat-markdown.tsx': 'disabled task-list checkbox in rendered Markdown',
  'features/items/slide-tag-manager.tsx': 'tag row hosting nested controls',
  'features/playback/audio-sync-editor.tsx': 'marker chips and bind-item picker trigger',
  'features/playback/audio-waveform-track.tsx': 'marker flags positioned on the waveform',
  'screens/automation-editor/flow-card.tsx': 'step card tile on the flow canvas',
  'screens/automation-editor/flow-label.tsx': 'label on a line of the flow canvas, with run states',
  'screens/settings/theme-card.tsx': 'visually hidden radio input of a theme card, whose label is the whole card',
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
