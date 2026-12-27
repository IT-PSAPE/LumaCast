import { describe, expect, it } from 'vitest';
import { resolveOnlineVideo } from '@lumacast/stream-model';

const player = (link: string) => {
  const video = resolveOnlineVideo(link);
  if (!video) return null;
  const url = new URL(video.playerUrl);
  return [video.site, url.origin + url.pathname, video.start];
};

describe('resolveOnlineVideo', () => {
  it.each([
    ['https://www.youtube.com/watch?v=M7lc1UVf-VE', 'YouTube', 'https://www.youtube.com/embed/M7lc1UVf-VE', 0],
    ['youtu.be/M7lc1UVf-VE?t=1m30s', 'YouTube', 'https://www.youtube.com/embed/M7lc1UVf-VE', 90],
    ['https://m.youtube.com/shorts/M7lc1UVf-VE', 'YouTube', 'https://www.youtube.com/embed/M7lc1UVf-VE', 0],
    ['https://www.youtube.com/live/M7lc1UVf-VE?si=x', 'YouTube', 'https://www.youtube.com/embed/M7lc1UVf-VE', 0],
    ['https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv/live', 'YouTube', 'https://www.youtube.com/embed/live_stream', 0],
    ['https://www.tiktok.com/@name/video/6718335390845095173?lang=en', 'TikTok', 'https://www.tiktok.com/player/v1/6718335390845095173', 0],
    ['https://www.instagram.com/p/CuE2WNQs6vH/?img_index=1', 'Instagram', 'https://www.instagram.com/p/CuE2WNQs6vH/embed/', 0],
    ['https://www.instagram.com/name/reel/CuE2WNQs6vH/', 'Instagram', 'https://www.instagram.com/reel/CuE2WNQs6vH/embed/', 0],
    ['https://www.facebook.com/name/videos/10153231379946729/', 'Facebook', 'https://www.facebook.com/plugins/video.php', 0],
    ['https://vimeo.com/76979871#t=20s', 'Vimeo', 'https://player.vimeo.com/video/76979871', 20],
    ['https://www.twitch.tv/somebody', 'Twitch', 'https://player.twitch.tv/', 0],
    ['https://www.twitch.tv/videos/1234567890?t=1h0m5s', 'Twitch', 'https://player.twitch.tv/', 3605],
    ['https://clips.twitch.tv/BraveClipName', 'Twitch', 'https://clips.twitch.tv/embed', 0],
  ])('plays %s in its platform’s player', (link, ...expected) => {
    expect(player(link)).toEqual(expected);
  });

  it.each([
    // These lead to the video's page first, so the link is opened as it is.
    'https://vm.tiktok.com/ZMabcdef/',
    'https://www.instagram.com/share/reel/BAabcdefg/',
    'https://fb.watch/abcdefg/',
    // No player of its own.
    'https://www.tiktok.com/@name/live',
    'https://example.com/live/stream.m3u8?token=1',
    'http://mediaserver/clip.mp4',
  ])('opens %s itself', (link) => {
    expect(resolveOnlineVideo(link)?.playerUrl).toBe(link);
  });

  it('keeps the key of an unlisted Vimeo video', () => {
    expect(resolveOnlineVideo('https://vimeo.com/76979871/0123456789')?.playerUrl).toContain('h=0123456789');
  });

  it.each(['', 'a video', 'video', 'file:///etc/hosts', 'javascript:alert(1)', 'https://user:secret@example.com/a', 'ftp://example.com/a.mp4'])('refuses %s', (link) => {
    expect(resolveOnlineVideo(link)).toBeNull();
  });
});
