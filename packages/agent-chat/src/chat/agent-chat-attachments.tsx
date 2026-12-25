import { FilePdf, FileText } from '@phosphor-icons/react';
import { cn, X } from '@lumacast/ui';
import { useAgentApp } from '../app';

/** A file sent with a message, or waiting to be. */
export function AttachmentChip({ name, onRemove }: { name: string; onRemove?: () => void }) {
  const pdf = name.toLowerCase().endsWith('.pdf');
  const Icon = pdf ? FilePdf : FileText;
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-control border border-primary bg-primary px-2 py-1 text-label-sm text-primary">
      <Icon aria-hidden="true" className={cn('size-icon-md shrink-0', pdf ? 'text-error' : 'text-secondary')} />
      <span title={name} className="min-w-0 truncate">{name}</span>
      {onRemove ? (
        <button type="button" aria-label={`Remove ${name}`} onClick={onRemove} className="shrink-0 cursor-pointer rounded-control text-tertiary outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-focus-ring">
          <X aria-hidden="true" className="size-icon-sm" />
        </button>
      ) : null}
    </span>
  );
}

/** Covers the pop-up while a file is held over it. */
export function DropOverlay() {
  const { copy } = useAgentApp();
  return (
    <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-surface bg-brand-soft backdrop-blur-xs">
      <div className="overflow-hidden rounded-container bg-primary">
        <div className="flex flex-col items-center gap-1 bg-brand-soft px-6 py-4 text-center">
          <span className="text-label-md text-primary">Drop to attach</span>
          <span className="text-body-sm text-secondary">{copy.attachable}</span>
        </div>
      </div>
    </div>
  );
}
