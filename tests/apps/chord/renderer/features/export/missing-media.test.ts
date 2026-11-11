import { describe, expect, it } from 'vitest';
import { missingExportMedia } from '../../../../../../apps/chord/renderer/features/export/export-plan';
import { defaultExportSettings } from '../../../../../../apps/chord/shared/export-presets';
import { createTestProject } from '../../test-store';

const audio = { path: '/a.mp3', name: 'a.mp3', durationMs: 1000 };
const image = { kind: 'image' as const, media: { path: '/b.png', name: 'b.png', durationMs: null }, fit: 'cover' as const, dim: 0, blur: 0, loop: false };

describe('missingExportMedia', () => {
  const video = defaultExportSettings(createTestProject());

  it('reports nothing for a project with no referenced media', () => {
    expect(missingExportMedia(createTestProject(), { audioUrl: null, backgroundUrl: null }, video)).toEqual({ audio: false, background: false });
  });

  it('reports referenced audio and background whose URL is unresolved', () => {
    const project = createTestProject({ audio, background: image });
    expect(missingExportMedia(project, { audioUrl: null, backgroundUrl: null }, video)).toEqual({ audio: true, background: true });
  });

  it('ignores audio when the video export excludes it', () => {
    const project = createTestProject({ audio });
    expect(missingExportMedia(project, { audioUrl: null, backgroundUrl: null }, { ...video, includeAudio: false }).audio).toBe(false);
  });

  it('audio-only exports need audio but not the background', () => {
    const project = createTestProject({ audio, background: image });
    expect(missingExportMedia(project, { audioUrl: null, backgroundUrl: null }, { kind: 'audio', format: 'm4a', quality: 'high' }))
      .toEqual({ audio: true, background: false });
  });

  it('is satisfied once URLs resolve', () => {
    const project = createTestProject({ audio, background: image });
    expect(missingExportMedia(project, { audioUrl: 'u', backgroundUrl: 'v' }, video)).toEqual({ audio: false, background: false });
  });
});
