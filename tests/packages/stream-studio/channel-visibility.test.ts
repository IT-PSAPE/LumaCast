import { expect, it } from 'vitest';
import { parseChannelKinds } from '../../../packages/stream-studio/src/features/channels/channel-visibility';

it('keeps the saved channels Stream still has, in card order', () => {
  expect(parseChannelKinds(null)).toEqual(['youtube', 'zoom', 'recording', 'replay']);
  expect(parseChannelKinds('["custom","replay","ndi","youtube"]')).toEqual(['youtube', 'replay']);
  expect(parseChannelKinds('not json')).toEqual(['youtube', 'zoom', 'recording', 'replay']);
});
