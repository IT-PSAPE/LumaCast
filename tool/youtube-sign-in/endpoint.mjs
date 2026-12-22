// Only the release owner sets this origin. Never accept a token destination
// from a renderer, an OAuth callback, a project or a runtime environment.
export function youtubeTokenEndpoint(value) {
  const origin = value?.trim();
  if (!origin) return '';
  const url = URL.parse(origin);
  if (!url || url.protocol !== 'https:' || (origin !== url.origin && origin !== url.origin + '/')) {
    throw new Error('Set LUMACAST_YOUTUBE_TOKEN_ORIGIN to an HTTPS origin without a path or credentials.');
  }
  return url.origin + '/youtube/token';
}
