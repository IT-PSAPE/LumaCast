import { useStreamStudio, type StreamSettingsPageId } from '@lumacast/stream-studio';
import { Button, EmptyState, Spinner } from '@lumacast/ui';
import { StreamScreenContent } from './screen-content';

/**
 * The Stream screen: playlists, scenes, Preview and Program, the Scene and Source library, Mixer and Channels.
 * Rendered by the Stream host inside the studio provider; handles the provider still starting or failing itself.
 */
export function StreamScreen({ onOpenSettings }: { onOpenSettings(page: StreamSettingsPageId): void }) {
  const { ready, loadingError, retryLoad } = useStreamStudio();

  if (loadingError) {
    return (
      <EmptyState.Root fill>
        <EmptyState.Title>Stream could not start</EmptyState.Title>
        <EmptyState.Description>{loadingError}</EmptyState.Description>
        <EmptyState.Action><Button onClick={retryLoad}>Retry</Button></EmptyState.Action>
      </EmptyState.Root>
    );
  }
  if (!ready) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner size="lg" tone="neutral" label="Starting Stream" />
      </div>
    );
  }
  return <StreamScreenContent onOpenSettings={onOpenSettings} />;
}
