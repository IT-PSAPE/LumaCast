import { afterEach, beforeEach, describe, expect, it } from 'vitest';

interface MediaSourceContract {
  buildMediaLibraryReference(fileName: string): string;
  getMediaLibraryDirectory(): string | null;
  isMediaLibraryReference(src: string): boolean;
  mediaLibraryFileName(src: string): string | null;
  resolveLocalMediaSourcePath(src: string): string | null;
  setMediaLibraryDirectory(directory: string | null): void;
}

const hash = 'a'.repeat(64);
const reference = `cast-media://library/${hash}.mp4`;

/** Both Electron processes keep their own implementation of this contract. */
export function testMediaSourceContract(media: MediaSourceContract): void {
  describe('media source contract', () => {
    beforeEach(() => media.setMediaLibraryDirectory(null));
    afterEach(() => media.setMediaLibraryDirectory(null));

    it('resolves local forms and rejects unsupported sources', () => {
      for (const source of [
        'cast-media://%2Ftmp%2Fclip.mp4',
        'cast-media://%252Ftmp%252Fclip.mp4',
        'file:///tmp/clip.mp4',
        '/tmp/clip.mp4',
      ]) {
        expect(media.resolveLocalMediaSourcePath(source), source).toBe('/tmp/clip.mp4');
      }
      for (const source of ['https://example.com/clip.mp4', 'clip.mp4', '', 'cast-media://%']) {
        expect(media.resolveLocalMediaSourcePath(source), source).toBeNull();
      }
    });

    it('resolves library references only when the directory is configured', () => {
      expect(media.getMediaLibraryDirectory()).toBeNull();
      expect(media.resolveLocalMediaSourcePath(reference)).toBeNull();
      media.setMediaLibraryDirectory('/userData/media');
      expect(media.getMediaLibraryDirectory()).toBe('/userData/media');
      expect(media.resolveLocalMediaSourcePath(reference)).toBe(`/userData/media/${hash}.mp4`);
      expect(media.resolveLocalMediaSourcePath(`cast-media://library/${hash}`)).toBe(`/userData/media/${hash}`);
      expect(media.resolveLocalMediaSourcePath(`cast-media://library/${hash}.abcdefghijkl`))
        .toBe(`/userData/media/${hash}.abcdefghijkl`);
    });

    it('rejects malformed library references without interpreting them as paths', () => {
      media.setMediaLibraryDirectory('/userData/media');
      for (const fileName of [
        'a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), '../../etc/passwd',
        `${hash}/extra`, `${hash}%2Ffoo`, `${hash}.abcdefghijklm`, `${hash}.M4V`, `${hash}.mp-4`,
      ]) {
        const source = `cast-media://library/${fileName}`;
        expect(media.resolveLocalMediaSourcePath(source), source).toBeNull();
        expect(media.isMediaLibraryReference(source), source).toBe(false);
        expect(media.mediaLibraryFileName(source), source).toBeNull();
      }
    });

    it('extracts and builds only valid library references', () => {
      expect(media.mediaLibraryFileName(reference)).toBe(`${hash}.mp4`);
      expect(media.isMediaLibraryReference(reference)).toBe(true);
      expect(media.buildMediaLibraryReference(`${hash}.mp4`)).toBe(reference);
      const legacySource = 'cast-media://%2Ftmp%2Fclip.mp4';
      expect(media.mediaLibraryFileName(legacySource)).toBeNull();
      expect(media.isMediaLibraryReference(legacySource)).toBe(false);
      expect(() => media.buildMediaLibraryReference('not-a-hash')).toThrow();
      expect(() => media.buildMediaLibraryReference(`${hash}/../x`)).toThrow();
    });
  });
}
