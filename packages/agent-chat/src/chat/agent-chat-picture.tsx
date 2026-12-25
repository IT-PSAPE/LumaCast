// Pictures in the chat: the ones a person attached and the ones a tool showed.
// A thread names its pictures; their bytes are read from main when shown.
import { ImageBroken } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import type { AgentPicture } from '@lumacast/agent-model';
import { cn, Modal, X } from '@lumacast/ui';
import { useAgentApp } from '../app';
import { useAgentChat } from './agent-chat-context';

const MAX_KEPT = 60;
const kept = new Map<string, string>();

/** Keeps a picture this window already has, so it is not asked for again. */
export function keepPicture(id: string, url: string): void {
  kept.delete(id);
  kept.set(id, url);
  for (const oldest of kept.keys()) {
    if (kept.size <= MAX_KEPT) break;
    kept.delete(oldest);
  }
}

/** A picture's URL; `undefined` while it is read, `null` when it is gone. */
function usePictureUrl(pictureId: string): string | null | undefined {
  const { bridge } = useAgentApp();
  const { threadId } = useAgentChat().state;
  const [read, setRead] = useState<{ id: string; url: string | null } | null>(null);
  const url = kept.get(pictureId) ?? (read?.id === pictureId ? read.url : undefined);
  const missing = url === undefined;

  useEffect(() => {
    if (!missing || !threadId) return undefined;
    let cancelled = false;
    void bridge.agentGetPicture({ threadId, pictureId }).catch(() => null).then((next) => {
      if (next) keepPicture(pictureId, next);
      if (!cancelled) setRead({ id: pictureId, url: next });
    });
    return () => { cancelled = true; };
  }, [bridge, missing, threadId, pictureId]);

  return url;
}

/** A small picture that opens larger. `size` gives its place while it is read. */
export function ChatPicture({ picture, name, className, size }: { picture: AgentPicture; name: string; className?: string; size: string }) {
  const url = usePictureUrl(picture.id);
  const [open, setOpen] = useState(false);
  if (!url) {
    return (
      <span className={cn('flex items-center justify-center rounded-control border border-secondary bg-tertiary text-tertiary', size)}>
        {url === null ? <ImageBroken role="img" aria-label="This picture is no longer available" className="size-icon-md" /> : null}
      </span>
    );
  }
  return (
    <>
      <button type="button" aria-label={`Open ${name}`} title={name} onClick={() => setOpen(true)} className="block max-w-full cursor-pointer overflow-hidden rounded-control border border-secondary outline-none focus-visible:ring-2 focus-visible:ring-focus-ring">
        <img src={url} alt={name} draggable={false} className={cn('block', className)} />
      </button>
      <Modal open={open} onClose={() => setOpen(false)} size="lg" className="w-auto max-w-[92vw]">
        <Modal.Header><Modal.Title className="truncate">{name}</Modal.Title></Modal.Header>
        <Modal.Body className="flex items-center justify-center p-3">
          <img src={url} alt={name} draggable={false} className="max-h-[78vh] max-w-full rounded-control object-contain" />
        </Modal.Body>
      </Modal>
    </>
  );
}

/** A picture waiting to be sent. */
export function PictureTile({ url, name, onRemove }: { url: string; name: string; onRemove: () => void }) {
  return (
    <span className="relative">
      <img src={url} alt={name} title={name} draggable={false} className="block size-14 rounded-control border border-secondary object-cover" />
      <button type="button" aria-label={`Remove ${name}`} onClick={onRemove} className="absolute top-0.5 right-0.5 flex cursor-pointer rounded-control bg-primary p-0.5 text-secondary outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-focus-ring">
        <X aria-hidden="true" className="size-icon-sm" />
      </button>
    </span>
  );
}
