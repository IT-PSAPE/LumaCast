import { cn } from '@lumacast/ui';
import type { ReactNode } from 'react';
import { useWideBar } from './use-media';

/** The bar along the bottom. It keeps its height whatever is in it. */
export function Bar({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  const wide = useWideBar();
  return <div role="toolbar" aria-label={label}
    className={cn('relative flex h-toolbar-lg shrink-0 items-center border-t border-secondary', wide ? 'gap-3 px-6' : 'gap-2 px-4', className)}>
    {children}
  </div>;
}

export function Divider() { return <span aria-hidden="true" className="h-5 w-px shrink-0 bg-(--border-color-primary)" />; }
export function Space() { return <span aria-hidden="true" className="min-w-0 flex-1" />; }

/** Why Export is off, where the bar has no room for it. It lies between the controls above the bar and those in it. */
export function BarNote({ children }: { children: string }) {
  const wide = useWideBar();
  return <p role="status" title={children}
    className={cn('absolute bottom-full z-20 -mb-3 max-w-100 truncate rounded-container border border-primary bg-primary px-2 py-1 text-label-sm text-primary', wide ? 'right-6' : 'right-4')}>
    {children}
  </p>;
}
