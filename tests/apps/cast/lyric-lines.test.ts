import { describe, expect, it } from 'vitest';
import { groupLyricVerses, parseLyricVerses, regroupLyricBlocks } from '../../../apps/cast/renderer/utils/lyric-lines';
import { destructiveLyricChanges } from '../../../apps/cast/renderer/features/items/use-lyric-editor-document';

describe('lyric regrouping', () => {
  it('regroups plain lines while preserving verse and textless slide boundaries', () => {
    const blocks = [
      { id: 'one', content: 'First\nSecond' },
      { id: 'two', content: 'Third' },
      { id: 'image', content: '' },
      { id: 'verse', content: 'Fourth\nFifth', startsVerse: true as const },
      { id: 'last', content: 'Sixth' },
    ];
    let id = 0;
    expect(regroupLyricBlocks(blocks, 3, () => `new-${++id}`)).toEqual([
      { id: 'one', content: 'First\nSecond\nThird' },
      { id: 'image', content: '' },
      { id: 'verse', content: 'Fourth\nFifth\nSixth', startsVerse: true },
    ]);
    expect(groupLyricVerses(parseLyricVerses('One\r\nTwo\n\nThree'), 2)).toEqual([
      { content: 'One\nTwo' }, { content: 'Three', startsVerse: true },
    ]);
  });

  it('identifies omitted slides and rich text replaced by regrouping', () => {
    const opening = {
      blocks: [{ id: 'one', content: 'First' }, { id: 'two', content: 'Second' }, { id: 'three', content: 'Third' }],
      richTextSlideIds: new Set(['one', 'three']),
    };
    const next = [{ id: 'one', content: 'First\nSecond' }, { id: 'three', content: 'Third' }];
    expect(destructiveLyricChanges(opening, next)).toEqual({ removed: 1, richTextReplaced: 1 });
    expect(destructiveLyricChanges(opening, opening.blocks)).toEqual({ removed: 0, richTextReplaced: 0 });
  });
});
