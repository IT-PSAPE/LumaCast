import { Banner, Button } from "@lumacast/ui";
import type { ActionFailure } from "../hooks/use-cloud-actions";

export function ActionErrors<Action>({ failures, onRetry, onDismiss, isBusy }: {
  failures: ActionFailure<Action>[];
  onRetry: (failure: ActionFailure<Action>) => void;
  onDismiss: (failure: ActionFailure<Action>) => void;
  isBusy: (failure: ActionFailure<Action>) => boolean;
}) {
  return failures.map((failure) => (
    <Banner key={failure.key} tone="error">
      <Banner.Icon />
      <Banner.Content>{failure.message}</Banner.Content>
      <Banner.Actions>
        <Button variant="ghost" disabled={isBusy(failure)} onClick={() => onRetry(failure)}>Retry</Button>
        <Banner.Dismiss onClick={() => onDismiss(failure)} />
      </Banner.Actions>
    </Banner>
  ));
}
