import type { ReactNode } from 'react';
import { EmptyState } from '@lumacast/ui';

/** Words in the middle of the stage, in place of a file that cannot be shown. */
export function Message({ icon, title, tone, children }: { icon: ReactNode; title: string; tone?: string; children: ReactNode }) {
  return <EmptyState.Root fill>
    <EmptyState.Icon className={`*:size-6 ${tone ?? ''}`}>{icon}</EmptyState.Icon>
    <EmptyState.Title className="max-w-none text-heading-md font-medium">{title}</EmptyState.Title>
    {children}
  </EmptyState.Root>;
}
