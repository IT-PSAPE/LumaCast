import type { ReactNode } from 'react';
import { Label } from '@lumacast/ui';

function Root({ children }: { children: ReactNode }) {
  return (
    <div className="border-b border-secondary">
      {children}
    </div>
  );
}

function Header({ children }: { children: ReactNode }) {
  return (
    <h3 className="m-0 flex h-row-lg items-center px-2">
      {typeof children === 'string' ? <Label.sm tone="primary">{children}</Label.sm> : children}
    </h3>
  );
}

function Body({ children }: { children: ReactNode }) {
  return (
    <div className="px-2 py-3 flex flex-col gap-2">
      {children}
    </div>
  );
}

function Row({ children }: { children: ReactNode }) {
  return (
    <div className="flex gap-1">
      {children}
    </div>
  );
}

export const Section = { Root, Header, Body, Row };
