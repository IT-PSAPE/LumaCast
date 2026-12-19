import { Banner, Button } from "@lumacast/ui";
import type { OperationCancellationFailure } from "../hooks/use-operation-cancellation";

export function OperationCancellationFeedback({
  failures,
  pendingIds,
  onRetry,
  onDismiss,
}: {
  failures: OperationCancellationFailure[];
  pendingIds: ReadonlySet<string>;
  onRetry: (failure: OperationCancellationFailure) => void;
  onDismiss: (failure: OperationCancellationFailure) => void;
}) {
  return failures.map((failure) => (
    <Banner key={failure.key} tone={failure.retryable ? "error" : "warning"}>
      <Banner.Icon /><Banner.Content>{failure.message}</Banner.Content>
      <Banner.Dismiss onClick={() => onDismiss(failure)} />
      {failure.retryable ? (
        <Banner.Actions>
          <Button variant="ghost" disabled={pendingIds.has(failure.operation.id)} onClick={() => onRetry(failure)}>Retry cancel</Button>
        </Banner.Actions>
      ) : null}
    </Banner>
  ));
}
