// Each block holds a paragraph or list item. A run stores only overrides,
// inheriting all other styles, including font family, from its box.

export interface RichRun {
  text: string;
  // Run-level style — OVERRIDES only. Any unset attribute ⇒ inherit Box-level.
  color?: string;
  weight?: number; // true numeric weight (e.g. 400, 700); not the box's numeric-string
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  // Absolute px size override (same unit as the Box-level fontSize). Scaled
  // proportionally by the box's auto-fit `fontScale` at resolve time.
  fontSize?: number;
}

export interface RichBlock {
  runs: RichRun[];
  listType?: 'bullet' | 'number'; // absent ⇒ plain paragraph
  indent: number; // 0 for v1; the schema is nesting-ready
}

export type RichBody = RichBlock[];
