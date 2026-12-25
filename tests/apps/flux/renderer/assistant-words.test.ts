import { isToolCallSettled, sentenceText, VERB_FORMS, type ToolCallPart } from '@lumacast/agent-chat';
import { expect, it } from 'vitest';
import { summarizeToolCall } from '../../../../apps/flux/renderer/assistant/words';
import { approvalQuestion, PERMISSION_AREAS, type NamedLibrary } from '../../../../apps/flux/shared/assistant-tools';

const id = (n: number) => `${n}`.repeat(8) + '-aaaa-bbbb';
const library: NamedLibrary = {
  shoots: [{ id: id(9), name: 'Gala' }],
  photos: [1, 2, 3].map((n) => ({ id: id(n), name: `${n}.jpg`, shootId: id(9), flag: n === 3 ? 'reject' : null })),
};
const step = (actionId: string, args: unknown = {}, result: unknown = {}, status: ToolCallPart['status'] = 'succeeded') =>
  summarizeToolCall({ type: 'tool_call', id: 'x', actionId, arguments: args, result, status, error: null } as unknown as ToolCallPart, library);
const said = (...args: Parameters<typeof step>) => sentenceText(step(...args).sentence);
const [one, two] = [id(1).slice(0, 8), id(2).slice(0, 8)], shoot = id(9).slice(0, 8);

it('names shoots and photos in what it did', () => {
  expect(said('get_shoot', { shoot })).toBe('Read Gala');
  expect(said('contact_sheet', { shoot, page: 2 })).toBe('Looked at Gala, page 2');
  expect(said('contact_sheet', { photos: [one, two] })).toBe('Looked at 2 photos');
  expect(said('check_photo', { photo: one })).toBe('Checked 1.jpg');
  expect(said('check_export', { job: 'j' })).toBe('Looked at the exported files');
  expect(said('check_export', { job: 'j', file: 1 }, { file: '/out/Gala-001.jpg' })).toBe('Looked at Gala-001.jpg');
  expect(said('suggest', { photos: [one] }, {}, 'running')).toBe('Measuring 1.jpg');
  expect(said('run_auto', { shoot })).toBe('Ran Auto on Gala');
  expect(said('undo', {}, { label: 'Edit' })).toBe('Undid “Edit”');
  expect(said('undo', { redo: true }, {}, 'running')).toBe('Redoing the last change');
  expect(said('import', { paths: ['/Volumes/Card 3'] }, {}, 'failed')).toBe('Couldn’t import from Card 3');
  expect(said('export', { shoot, directory: '/Users/a/Client gallery' }, {}, 'denied')).toBe('Skipped exporting 2 photos to Client gallery');
});

it('lists what an edit changed', () => {
  const single = step('edit_photos', { edits: [{ photos: [one, two], patch: { exposure: 0.4, shadows: -15, crop: null }, heal: [{ x: 0, y: 0, radius: 0.01 }] }] });
  expect(sentenceText(single.sentence)).toBe('Edited 2 photos');
  expect(single.rows.map(({ label }) => label)).toEqual(['Exposure +0.4', 'Shadows −15', 'Crop off', '1 repair']);
  expect(step('edit_photos', { edits: [{ photos: [one], patch: { exposure: 1 } }, { photos: [two], turn: 'left' }] }).rows)
    .toEqual([{ label: '1.jpg', after: 'Exposure +1' }, { label: '2.jpg', after: 'Turn left' }]);
  const flags = step('set_flags', { pick: [one], reject: [two], stars: [{ photos: [one], stars: 5 }] });
  expect(sentenceText(flags.sentence)).toBe('Flagged 2 photos');
  expect(flags.rows).toEqual([{ label: 'Picks', after: '1' }, { label: 'Rejects', after: '1' }, { label: '5 stars', after: '1' }]);
});

it('has plain words for every tool, whatever arguments it gets', () => {
  const tools = [...PERMISSION_AREAS.flatMap(({ tools: list }) => list.map((tool) => tool.id)), 'get_editing_guide', 'get_import', 'get_auto', 'get_export', 'check_export', 'gone'];
  for (const tool of tools) for (const args of [{}, null, 'text', { shoot: 'gone', photos: ['gone'], edits: 3, paths: 3, directory: 3 }]) {
    const sentence = said(tool, args, null, 'awaiting_permission');
    expect(VERB_FORMS, sentence).toHaveProperty(sentence.split(' ')[0]!);
    expect(sentence).not.toMatch(/undefined|null|\bgone\b/);
  }
  expect(isToolCallSettled('succeeded')).toBe(true);
});

it('asks about an export and an import in one short line', () => {
  expect(approvalQuestion('export', { shoot, directory: '/Users/a/Client gallery/' }, library)).toEqual({ question: 'Export 2 photos to Client gallery?', detail: '/Users/a/Client gallery/' });
  expect(approvalQuestion('export', { photos: [one, id(3)], directory: 'C:\\Out' }, library).question).toBe('Export 2 photos to Out?');
  expect(approvalQuestion('export', { shoot, flag: 'reject', directory: '/out' }, library).question).toBe('Export 1 photo to out?');
  expect(approvalQuestion('import', { paths: ['/Volumes/Card 3'] }, library).question).toBe('Import from Card 3?');
  expect(approvalQuestion('import', { paths: ['/Volumes/Card 3'], copyTo: '/Users/a/Pictures/LumaFlux' }, library))
    .toEqual({ question: 'Copy and import Card 3?', detail: '/Volumes/Card 3', row: { label: 'Copies go to', after: '/Users/a/Pictures/LumaFlux' } });
  expect(approvalQuestion('import', { paths: ['/Volumes/Card 3', '/b'], copyTo: '/c' }, library).question).toBe('Copy and import from 2 places?');
  expect(step('import', { paths: ['/Volumes/Card 3'] }, { imported: 2, copiedTo: '/Users/a/Pictures/LumaFlux/Gala', notCopied: 1 }).rows)
    .toEqual([{ label: 'Imported', after: '2' }, { label: 'Copied to', after: '/Users/a/Pictures/LumaFlux/Gala' }, { label: 'Not copied', after: '1' }]);
  expect(approvalQuestion('import', {}, library)).toEqual({ question: 'Import photos?' });
});
