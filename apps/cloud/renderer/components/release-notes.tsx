import { Body, Label } from "@lumacast/ui";
import { parseReleaseNotes } from "../release-notes";

/** A release's notes as plain text: headings, paragraphs and bullet lists. */
export function ReleaseNotes({ markdown }: { markdown: string }) {
  const blocks = parseReleaseNotes(markdown);
  return (
    <div className="flex flex-col gap-1.5">
      {blocks.map((block, index) => {
        switch (block.kind) {
          case "heading":
            return <Label.sm key={index} tone="secondary" weight="strong">{block.text}</Label.sm>;
          case "paragraph":
            return <Body.sm key={index} tone="secondary">{block.text}</Body.sm>;
          case "list":
            return (
              <ul key={index} className="m-0 flex list-disc flex-col gap-0.5 pl-4 text-body-sm text-secondary marker:text-tertiary">
                {block.items.map((item, itemIndex) => <li key={itemIndex}>{item}</li>)}
              </ul>
            );
        }
      })}
    </div>
  );
}
