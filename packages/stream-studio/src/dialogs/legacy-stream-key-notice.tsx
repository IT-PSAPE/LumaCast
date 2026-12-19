import { Banner, Button } from '@lumacast/ui';

/** The old shared key is never reused because its destination is unknown. */
export function LegacyStreamKeyNotice({ onDiscard }: { onDiscard(): void }) {
  return (
    <Banner tone="warning" size="sm">
      <Banner.Icon />
      <Banner.Content>The previous stream key could not be assigned safely. Enter a new key for the destination or discard the old key.</Banner.Content>
      <Banner.Actions><Button type="button" size="sm" variant="default" onClick={onDiscard}>Discard old key</Button></Banner.Actions>
    </Banner>
  );
}
