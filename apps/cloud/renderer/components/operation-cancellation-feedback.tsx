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
    <Banner
      key={failure.key}
      tone={failure.retryable ? "error" : "warning"}
      onDismiss={() => onDismiss(failure)}
      action={failure.retryable ? (
        <Button
          variant="ghost"
          disabled={pendingIds.has(failure.operation.id)}
          onClick={() => onRetry(failure)}
        >
          Retry cancel
        </Button>
      ) : undefined}
    >
      {failure.message}
    </Banner>
  ));
}
