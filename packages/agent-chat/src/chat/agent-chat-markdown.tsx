import { memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cn } from '@lumacast/ui';

// react-markdown escapes raw HTML by default (no rehype-raw) — that stays
// off deliberately, so an assistant reply can never inject markup.
const markdownComponents: Components = {
  p: ({ children }) => <p className="my-1.5 first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="my-1.5 list-disc space-y-0.5 pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="my-1.5 list-decimal space-y-0.5 pl-5">{children}</ol>,
  li: ({ children }) => <li>{children}</li>,
  h1: ({ children }) => <h1 className="mt-3 mb-1 text-label-md text-primary first:mt-0">{children}</h1>,
  h2: ({ children }) => <h2 className="mt-3 mb-1 text-label-md text-primary first:mt-0">{children}</h2>,
  h3: ({ children }) => <h3 className="mt-3 mb-1 text-label-md text-primary first:mt-0">{children}</h3>,
  h4: ({ children }) => <h4 className="mt-3 mb-1 text-label-md text-primary first:mt-0">{children}</h4>,
  h5: ({ children }) => <h5 className="mt-3 mb-1 text-label-md text-primary first:mt-0">{children}</h5>,
  h6: ({ children }) => <h6 className="mt-3 mb-1 text-label-md text-primary first:mt-0">{children}</h6>,
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  em: ({ children }) => <em>{children}</em>,
  blockquote: ({ children }) => <blockquote className="my-1.5 border-l-2 border-secondary pl-3 text-secondary">{children}</blockquote>,
  hr: () => <hr className="my-2 border-secondary" />,
  // No IPC for opening external URLs and navigation is locked down
  // — render link text only, never a real, clickable `href`.
  a: ({ children, href }) => (
    <span className="text-brand underline decoration-brand/60" title={href}>
      {children}
    </span>
  ),
  // Rendered directly from the hast node rather than through `children`
  // (which would recurse through the `code` component below and pick up its
  // inline pill styling) so a fenced block always gets plain block styling.
  pre: ({ node }) => (
    <pre className="my-1.5 max-w-full overflow-x-auto rounded-control bg-tertiary px-2 py-1.5 font-mono text-body-sm text-primary">
      <code>{extractHastText(node)}</code>
    </pre>
  ),
  code: ({ className, children }) => (
    <code className={cn('rounded-control bg-tertiary px-1 py-0.5 font-mono text-body-sm', className)}>{children}</code>
  ),
  table: ({ children }) => (
    <div className="my-1.5 max-w-full overflow-x-auto">
      <table className="text-body-md">{children}</table>
    </div>
  ),
  th: ({ children }) => <th className="border border-secondary px-2 py-1 text-left">{children}</th>,
  td: ({ children }) => <td className="border border-secondary px-2 py-1 text-left">{children}</td>,
  // GFM task-list checkboxes render, but read-only — this is a transcript of
  // what happened, not an editable list.
  input: ({ type, checked }) => (type === 'checkbox' ? <input type="checkbox" checked={checked} disabled aria-label={checked ? 'Completed' : 'Not completed'} className="mr-1 align-middle" /> : null),
};

// Duck-typed against hast's Element/Text shape rather than importing `hast`
// directly: react-markdown re-exports its node types, but pulling in a
// transitive dependency's package just for this one recursive walk isn't
// worth the coupling.
function extractHastText(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const candidate = node as { type?: string; value?: unknown; children?: unknown[] };
  if (candidate.type === 'text') return typeof candidate.value === 'string' ? candidate.value : '';
  if (Array.isArray(candidate.children)) return candidate.children.map(extractHastText).join('');
  return '';
}

/** Parsed again only when its text changes. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
      {text}
    </ReactMarkdown>
  );
});
