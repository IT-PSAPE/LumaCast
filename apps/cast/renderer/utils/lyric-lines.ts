export const MIN_LINES_PER_SLIDE = 1;
export const MAX_LINES_PER_SLIDE = 4;
export const DEFAULT_LINES_PER_SLIDE = 2;

export interface LyricSlideText {
  content: string;
  /** The slide opens a verse, so regrouping never joins it to the slide before. */
  startsVerse?: true;
}

export interface LyricSlideBlock extends LyricSlideText {
  id: string;
}

export function normalizeLineBreaks(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[\u2028\u2029]/g, '\n');
}

export function countLines(content: string): number {
  return content.split('\n').length;
}

/** Pasted lyrics as verses of trimmed lines. A blank line ends a verse. */
export function parseLyricVerses(text: string): string[][] {
  const verses: string[][] = [];
  let verse: string[] = [];
  for (const rawLine of normalizeLineBreaks(text).split('\n')) {
    const line = rawLine.trim();
    if (line) {
      verse.push(line);
    } else if (verse.length > 0) {
      verses.push(verse);
      verse = [];
    }
  }
  if (verse.length > 0) verses.push(verse);
  return verses;
}

export function groupLyricVerses(verses: string[][], linesPerSlide: number): LyricSlideText[] {
  return verses.flatMap((lines, verseIndex) => {
    const slides: LyricSlideText[] = [];
    for (let start = 0; start < lines.length; start += linesPerSlide) {
      const content = lines.slice(start, start + linesPerSlide).join('\n');
      slides.push(start === 0 && verseIndex > 0 ? { content, startsVerse: true } : { content });
    }
    return slides;
  });
}

/**
 * Lays the whole song out again at a new number of lines per slide. A slide
 * keeps the id of the slide its first line came from, so saved slides are
 * edited rather than replaced. Slides without text (a picture on its own, for
 * example) stay where they are.
 */
export function regroupLyricBlocks(blocks: LyricSlideBlock[], linesPerSlide: number, newId: () => string): LyricSlideBlock[] {
  const regrouped: LyricSlideBlock[] = [];
  const usedIds = new Set<string>();
  let group: { id: string; lines: string[]; startsVerse?: true } | null = null;

  function closeGroup() {
    if (!group) return;
    const id = usedIds.has(group.id) ? newId() : group.id;
    usedIds.add(id);
    regrouped.push({ id, content: group.lines.join('\n'), ...(group.startsVerse ? { startsVerse: true } : {}) });
    group = null;
  }

  for (const block of blocks) {
    const lines = block.content.split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
    if (lines.length === 0) {
      closeGroup();
      usedIds.add(block.id);
      regrouped.push(block);
      continue;
    }
    if (block.startsVerse) closeGroup();
    lines.forEach((line, index) => {
      group ??= { id: block.id, lines: [], ...(block.startsVerse && index === 0 ? { startsVerse: true } : {}) };
      group.lines.push(line);
      if (group.lines.length === linesPerSlide) closeGroup();
    });
  }
  closeGroup();
  return regrouped;
}

/** One slide as two: between lines, or between words when there is a single line. Null when there is nowhere to split. */
export function splitLyricInTwo(content: string): [string, string] | null {
  const lines = content.split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
  if (lines.length > 1) {
    const middle = Math.ceil(lines.length / 2);
    return [lines.slice(0, middle).join('\n'), lines.slice(middle).join('\n')];
  }
  const words = (lines[0] ?? '').split(/\s+/).filter(Boolean);
  if (words.length < 2) return null;
  const half = words.join(' ').length / 2;
  let best = 1;
  for (let count = 1; count < words.length; count += 1) {
    const distance = Math.abs(words.slice(0, count).join(' ').length - half);
    if (distance < Math.abs(words.slice(0, best).join(' ').length - half)) best = count;
  }
  return [words.slice(0, best).join(' '), words.slice(best).join(' ')];
}

/** The line count most of the song's slides use, as a lines-per-slide choice. */
export function commonLinesPerSlide(contents: string[]): number {
  const counts = new Map<number, number>();
  for (const content of contents) {
    if (!content.trim()) continue;
    const lines = Math.min(MAX_LINES_PER_SLIDE, countLines(content.trim()));
    counts.set(lines, (counts.get(lines) ?? 0) + 1);
  }
  let common = DEFAULT_LINES_PER_SLIDE;
  let best = 0;
  for (const [lines, count] of counts) {
    if (count > best || (count === best && lines > common)) {
      common = lines;
      best = count;
    }
  }
  return common;
}
