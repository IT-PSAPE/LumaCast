import { Broadcast } from '@phosphor-icons/react';
import { Button, EmptyState, Spinner } from '@lumacast/ui';

/** Shown where Stream would be while its runtime starts, and, with Retry, when it could not. */
export function StreamStartPanel({ failure, onRetry }: { failure?: string; onRetry?: () => void }) {
  return (
    <EmptyState.Root fill data-stream-start={failure === undefined ? 'starting' : 'failed'}>
      <EmptyState.Icon>{failure === undefined ? <Spinner size="md" /> : <Broadcast weight="duotone" className="size-icon-lg" aria-hidden="true" />}</EmptyState.Icon>
      {failure === undefined ? (
        <EmptyState.Title role="status">Starting Stream</EmptyState.Title>
      ) : (
        <>
          <EmptyState.Title>Stream could not start</EmptyState.Title>
          <EmptyState.Description role="alert">{failure}</EmptyState.Description>
          {onRetry && <EmptyState.Action><Button onClick={onRetry}>Retry</Button></EmptyState.Action>}
        </>
      )}
    </EmptyState.Root>
  );
}
