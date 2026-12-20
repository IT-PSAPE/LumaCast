// Release notes arrive as GitHub Markdown. LumaCloud shows them as plain
// text: headings, paragraphs and bullet lists, with inline formatting, links
// and images reduced to their words. Nothing is ever rendered as HTML, so a
// release body cannot inject markup or links into the window.

export type NotesBlock =
  | { kind: "heading"; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; items: string[] };

// A link target, allowing one level of brackets inside it ("…/Foo_(bar)").
const TARGET = String.raw`\((?:[^()]|\([^()]*\))*\)`;
const IMAGE = new RegExp(String.raw`!\[[^\]]*\]` + TARGET, "g");
const LINK = new RegExp(String.raw`\[([^\]]*)\]` + TARGET, "g");

/** Inline Markdown reduced to its readable words. */
export function plainInline(text: string): string {
  return text
    .replace(IMAGE, "") // images
    .replace(LINK, "$1") // links keep their text
    .replace(/<[^>]+>/g, "") // inline HTML
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/(?<!\w)__(.+?)__(?!\w)/g, "$1")
    .replace(/\*(\S(?:.*?\S)?)\*/g, "$1")
    // Underscores inside words (snake_case names) are not emphasis.
    .replace(/(?<!\w)_(\S(?:.*?\S)?)_(?!\w)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

const HEADING = /^#{1,6}\s+(.*)$/;
const BULLET = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;

export function parseReleaseNotes(markdown: string): NotesBlock[] {
  const blocks: NotesBlock[] = [];
  let paragraph: string[] = [];
  let list: string[] | null = null;

  const flushParagraph = () => {
    const text = plainInline(paragraph.join(" "));
    if (text) blocks.push({ kind: "paragraph", text });
    paragraph = [];
  };
  const flushList = () => {
    if (list && list.length > 0) blocks.push({ kind: "list", items: list });
    list = null;
  };

  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    if (!line.trim() || RULE.test(line)) {
      flushParagraph();
      flushList();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flushParagraph();
      flushList();
      const text = plainInline(heading[1] ?? "");
      if (text) blocks.push({ kind: "heading", text });
      continue;
    }
    const bullet = BULLET.exec(line);
    if (bullet) {
      flushParagraph();
      const text = plainInline(bullet[1] ?? "");
      if (text) (list ??= []).push(text);
      continue;
    }
    if (list && /^\s{2,}\S/.test(line)) {
      // A wrapped list item continues on an indented line.
      const last = list.length - 1;
      list[last] = plainInline(`${list[last]} ${line}`);
      continue;
    }
    flushList();
    paragraph.push(line);
  }
  flushParagraph();
  flushList();
  return blocks;
}
