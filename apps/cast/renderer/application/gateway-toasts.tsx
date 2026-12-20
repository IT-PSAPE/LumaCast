import { useEffect } from 'react';
import { Toaster, useToast } from '@lumacast/ui';
import { setCastErrorReporter } from '@renderer/runtime/cast-gateway';

/**
 * Surfaces failures reported through the renderer gateway (`reportCastError`,
 * `guarded`, `optimistic`) as error toasts. Mount once, inside the app root.
 */
export function CastGatewayToasts() {
  const { toast } = useToast();
  useEffect(
    () => setCastErrorReporter(({ label, message }) => {
      // One toast per operation: a repeat failure replaces it instead of stacking.
      toast({ id: `castapi-${label}`, tone: 'error', title: `${label} failed`, description: message });
    }),
    [toast],
  );
  return <Toaster position="bottom-right" className="mb-chrome-status" max={3} />;
}
