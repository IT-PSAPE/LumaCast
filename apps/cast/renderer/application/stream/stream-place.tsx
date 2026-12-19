import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useStreamSettingsOutlet } from '../../features/stream-settings';

/** Where the Stream host draws: the main area (the Stream screen), the Settings outlet (a Stream settings page), or nowhere. */
export type StreamPlacement = 'screen' | 'settings' | 'none';

export function StreamPlace({ placement, children }: { placement: StreamPlacement; children: ReactNode }) {
  const outlet = useStreamSettingsOutlet();
  if (placement === 'screen') return <div className="h-full min-h-0" data-ui-region="stream-host">{children}</div>;
  if (placement === 'settings' && outlet) return createPortal(children, outlet);
  return null;
}
