import { useId, type ReactNode } from 'react';
import { Body } from '@lumacast/ui';
import { castApi } from '@renderer/runtime/cast-gateway';

/** "this Mac" where that is true, "this computer" elsewhere. */
export const thisComputer = () => (castApi.platform === 'darwin' ? 'this Mac' : 'this computer');

export function SettingSection({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <header className="flex flex-col gap-1">
        <h2 id={titleId} className="text-label-md font-semibold text-primary">{title}</h2>
        <Body.sm tone="secondary">{description}</Body.sm>
      </header>
      {children}
    </section>
  );
}

export function SettingGroup({ title, children }: { title: string; children: ReactNode }) {
  const titleId = useId();
  return (
    <div role="group" aria-labelledby={titleId} className="flex flex-col gap-1">
      <h3 id={titleId} className="text-label-sm font-semibold text-secondary">{title}</h3>
      {children}
    </div>
  );
}

/** A plain row: mark, name with a line under it, and the controls at its end. */
export function SettingRow({ leading, title, support, children }: { leading?: ReactNode; title: ReactNode; support?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-3 py-2">
      {leading}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <Body.md tone="primary">{title}</Body.md>
        {support}
      </div>
      {children ? <div className="flex shrink-0 items-center gap-3">{children}</div> : null}
    </div>
  );
}

export function ErrorLine({ children }: { children: string | null }) {
  return children ? <Body.sm role="alert" tone="error">{children}</Body.sm> : null;
}
