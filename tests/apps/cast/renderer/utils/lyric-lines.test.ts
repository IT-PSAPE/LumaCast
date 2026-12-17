import { describe, expect, it } from 'vitest';
import {
  commonLinesPerSlide,
  groupLyricVerses,
  parseLyricVerses,
  regroupLyricBlocks,
  splitLyricInTwo,
} from '../../../../../apps/cast/renderer/utils/lyric-lines';

describe('parseLyricVerses', () => {
  it('trims lines and ends a verse at each blank line, whatever the line endings', () => {
    expect(parseLyricVerses('  one \r\ntwo\r\r\n \n\nthree\u2028four\n')).toEqual([['one', 'two'], ['three', 'four']]);
  });

  it('is empty for blank text', () => {
    expect(parseLyricVerses(' \n\n ')).toEqual([]);
  });
});

describe('groupLyricVerses', () => {
  it('fills slides to the line count without joining two verses', () => {
    expect(groupLyricVerses([['a', 'b', 'c'], ['d', 'e']], 2)).toEqual([
      { content: 'a\nb' },
      { content: 'c' },
      { content: 'd\ne', startsVerse: true },
    ]);
  });
});

describe('regroupLyricBlocks', () => {
  const ids = () => {
    let next = 0;
    return () => `new-${next += 1}`;
  };

  it('joins slides up to the new count and keeps the id of the first line', () => {
    const blocks = [{ id: 's1', content: 'a\nb' }, { id: 's2', content: 'c\nd' }, { id: 's3', content: 'e' }];
    expect(regroupLyricBlocks(blocks, 4, ids())).toEqual([{ id: 's1', content: 'a\nb\nc\nd' }, { id: 's3', content: 'e' }]);
  });

  it('gives the extra slides new ids when one slide becomes several', () => {
    expect(regroupLyricBlocks([{ id: 's1', content: 'a\nb\nc' }], 1, ids())).toEqual([
      { id: 's1', content: 'a' },
      { id: 'new-1', content: 'b' },
      { id: 'new-2', content: 'c' },
    ]);
  });

  it('starts a slide at each verse and leaves slides without text alone', () => {
    const blocks = [
      { id: 's1', content: 'a' },
      { id: 's2', content: 'b', startsVerse: true as const },
      { id: 'picture', content: '' },
      { id: 's3', content: 'c' },
    ];
    expect(regroupLyricBlocks(blocks, 4, ids())).toEqual(blocks);
  });
});

describe('splitLyricInTwo', () => {
  it('splits between lines, the larger half first', () => {
    expect(splitLyricInTwo('a\nb\nc')).toEqual(['a\nb', 'c']);
  });

  it('splits a single line at the word nearest the middle', () => {
    expect(splitLyricInTwo('every hand is open and every door is wide')).toEqual(['every hand is open and', 'every door is wide']);
  });

  it('cannot split a single word', () => {
    expect(splitLyricInTwo('Hallelujah')).toBeNull();
    expect(splitLyricInTwo('  ')).toBeNull();
  });
});

describe('commonLinesPerSlide', () => {
  it('reads the count most slides use and stays within the choices', () => {
    expect(commonLinesPerSlide(['a\nb', 'c\nd', 'e', ''])).toBe(2);
    expect(commonLinesPerSlide(['a\nb\nc\nd\ne\nf'])).toBe(4);
    expect(commonLinesPerSlide([])).toBe(2);
  });
});
