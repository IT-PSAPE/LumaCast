import { describe, expect, it } from 'vitest';
import { convertData } from '../../../apps/recast/main/data';
import { choicesFor, needsEdit } from '../../../apps/recast/renderer/model';
import type { FileInfo } from '../../../apps/recast/shared/api';

describe('conversion and editing', () => {
  it('preserves quoted data through conversion and rejects ambiguous headers', () => {
    const csv = 'name,notes\r\nAda,"line 1\nline ""2"""\r\n';
    const json = convertData(csv, 'csv', 'json');
    expect(JSON.parse(json)).toEqual([{ name: 'Ada', notes: 'line 1\nline "2"' }]);
    expect(convertData(json, 'json', 'csv')).toBe(csv);
    expect(() => convertData('name,name\nA,B', 'csv', 'json')).toThrow('unique');
  });

  it('excludes audio outputs for silent video and recognizes an unchanged edit', () => {
    const file: FileInfo = { id: 'v', name: 'clip.mp4', bytes: 1, extension: 'mp4', category: 'video',
      duration: 10, hasAudio: false, previewable: true };
    expect(choicesFor(file, 'convert')).toContain('webm');
    expect(choicesFor(file, 'convert')).not.toContain('mp3');
    expect(needsEdit({ file, drafts: { edit: { format: 'mp4', quality: 85, start: 0, end: 10 } } })).toBe(true);
    expect(needsEdit({ file, drafts: { edit: { format: 'mp4', quality: 85, start: 2, end: 10 } } })).toBe(false);
  });
});
