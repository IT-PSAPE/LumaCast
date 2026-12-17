import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { withoutZoomResources } from '../../../../packages/stream-host/script/builder-config.mjs';
import { createPackPlan, parseOptions, validateNoZoomHost } from '../../../../packages/stream-host/script/pack.mjs';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../');
// electron-builder.yml addresses the host package's staged files relative to the app directory.
const hostRoot = '../../packages/stream-host';

describe('Stream local package plan', () => {
  it('keeps the verified engine and audio preparation while skipping only Zoom', () => {
    const steps = createPackPlan(true);

    expect(steps.map((step) => step.kind === 'script' ? step.file : step.kind === 'bin' ? step.commandName : step.kind)).toEqual([
      'prepare-media-engine.mjs',
      'prepare-application-audio.mjs',
      'electron-vite',
      'builder',
    ]);
    expect(steps.at(-1)).toMatchObject({ kind: 'builder', args: ['--dir'] });
  });

  it('keeps the existing Zoom preparation in the default package plan', () => {
    expect(createPackPlan(false).map((step) => step.kind === 'script' ? step.file : step.kind === 'bin' ? step.commandName : step.kind)).toEqual([
      'prepare-media-engine.mjs',
      'prepare-application-audio.mjs',
      'prepare-zoom-native.mjs',
      'electron-vite',
      'builder',
    ]);
  });

  it('accepts only the explicit local no-Zoom option', () => {
    expect(parseOptions([])).toEqual({ withoutZoom: false });
    expect(parseOptions(['--without-zoom'])).toEqual({ withoutZoom: true });
    expect(() => parseOptions(['--target', 'win'])).toThrow('Usage:');
  });

  it.each([
    ['win32', 'x64'],
    ['darwin', 'x64'],
    ['darwin', 'arm64'],
  ])('allows the supported local package host %s-%s', (platform, arch) => {
    expect(() => validateNoZoomHost(platform, arch)).not.toThrow();
  });

  it.each([
    ['linux', 'x64'],
    ['win32', 'arm64'],
    ['darwin', 'ia32'],
  ])('rejects unsupported local package host %s-%s', (platform, arch) => {
    expect(() => validateNoZoomHost(platform, arch)).toThrow(`not ${platform}-${arch}`);
  });
});

describe('Stream builder config without Zoom', () => {
  const appDirectory = path.join(repoRoot, 'apps/stream');
  const baseConfig = yaml.load(fs.readFileSync(path.join(appDirectory, 'electron-builder.yml'), 'utf8'));

  it('retains Zoom resources and macOS signing paths in the shipping config', () => {
    expect(baseConfig.win.extraResources.some((resource: { from: string }) => resource.from === `${hostRoot}/native/zoom/stage/windows`)).toBe(true);
    expect(baseConfig.mac.extraResources.some((resource: { from: string }) => resource.from === `${hostRoot}/native/zoom/stage/macos`)).toBe(true);
    expect(baseConfig.mac.binaries).toEqual(expect.arrayContaining([
      'Contents/Resources/zoom-sdk/lumastream-zoom-sdk.node',
      'Contents/Resources/zoom-sdk/ZoomSDK.framework/Versions/A/ZoomSDK',
      'Contents/Resources/zoom-sdk/protobuf.framework/Versions/A/protobuf',
    ]));
  });

  it('removes only Zoom staged resources and macOS signing paths for local packaging', () => {
    const localConfig = withoutZoomResources(baseConfig);

    expect(localConfig.win.extraResources.map((resource: { from: string }) => resource.from)).not.toContain(`${hostRoot}/native/zoom/stage/windows`);
    expect(localConfig.mac.extraResources.map((resource: { from: string }) => resource.from)).not.toContain(`${hostRoot}/native/zoom/stage/macos`);
    expect(localConfig.mac.extraResources.map((resource: { from: string }) => resource.from)).not.toContain(`${hostRoot}/native/zoom/stage/third-party`);
    expect(localConfig.mac.binaries).not.toEqual(expect.arrayContaining([
      'Contents/Resources/zoom-sdk/lumastream-zoom-sdk.node',
      'Contents/Resources/zoom-sdk/ZoomSDK.framework/Versions/A/ZoomSDK',
      'Contents/Resources/zoom-sdk/protobuf.framework/Versions/A/protobuf',
    ]));

    expect(localConfig.win.extraResources.map((resource: { from: string }) => resource.from)).toContain(`${hostRoot}/vendor/ffmpeg/bin`);
    expect(localConfig.win.extraResources.map((resource: { from: string }) => resource.from)).toContain(`${hostRoot}/native/audio-loopback/publish/AudioLoopback.exe`);
    expect(localConfig.mac.extraResources.map((resource: { from: string }) => resource.from)).toContain(`${hostRoot}/vendor/ffmpeg/bin`);
    expect(localConfig.mac.extraResources.map((resource: { from: string }) => resource.from)).toContain(`${hostRoot}/native/audio-tap/build/lumastream-audio-tap`);
    expect(localConfig.mac.binaries).toContain('Contents/Resources/media-engine/ffmpeg');
    expect(localConfig.mac.binaries).toContain('Contents/Resources/application-audio/lumastream-audio-tap');
    expect(baseConfig.mac.binaries).toHaveLength(5);
  });
});
