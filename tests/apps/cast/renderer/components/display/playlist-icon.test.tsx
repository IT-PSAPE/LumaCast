import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { PLAYLIST_ICONS, PlaylistIcon } from '../../../../../../apps/cast/renderer/components/display/playlist-icon';

afterEach(cleanup);

describe('PLAYLIST_ICONS', () => {
  it('lists the icons in picker order, starting with the default list icon', () => {
    expect(PLAYLIST_ICONS.map((option) => option.id)).toEqual([
      'list', 'calendar-blank', 'sun', 'moon', 'star', 'heart', 'fire', 'sparkle', 'church', 'cross', 'book-open',
      'hands-praying', 'bird', 'plant', 'tree-evergreen', 'campfire', 'music-notes', 'microphone-stage', 'guitar',
      'piano-keys', 'headphones', 'speaker-high', 'video-camera', 'film-slate', 'users-three', 'baby',
      'graduation-cap', 'megaphone', 'confetti', 'gift', 'trophy', 'flag',
    ]);
    expect(new Set(PLAYLIST_ICONS.map((option) => option.label)).size).toBe(PLAYLIST_ICONS.length);
  });
});

describe('PlaylistIcon', () => {
  const markup = (icon: string | null | undefined) => {
    const { container, unmount } = render(<PlaylistIcon icon={icon} />);
    const html = container.innerHTML;
    unmount();
    return html;
  };

  it('draws the default list icon for null, undefined and unknown names', () => {
    const fallback = markup(null);
    expect(fallback).toContain('<svg');
    expect(markup(undefined)).toBe(fallback);
    expect(markup('not-an-icon')).toBe(fallback);
  });

  it('draws a different glyph for a known icon, and applies the class name', () => {
    expect(markup('church')).not.toBe(markup(null));
    const { container } = render(<PlaylistIcon icon="church" className="text-brand" />);
    expect(container.querySelector('svg')?.getAttribute('class')).toContain('text-brand');
  });
});
