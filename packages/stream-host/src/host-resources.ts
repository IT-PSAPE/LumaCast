import path from 'node:path';
import { applicationAudioHelperFilename, type StreamPlatform } from '@lumacast/stream-model';
import type { StreamHostResources } from './create-stream-host';

export interface StreamHostResourceOptions {
  /** `app.isPackaged`. */
  packaged: boolean;
  /** `process.resourcesPath`. Only read when packaged. */
  resourcesPath: string;
  /** The `packages/stream-host` directory. Only read when unpackaged. */
  hostRoot: string;
  platform: StreamPlatform;
  /** Directory of the app's main bundle, which holds the two bundles named below. */
  bundleDirectory: string;
  /** The NDI utility-process bundle inside `bundleDirectory`. */
  ndiHostFile: string;
  /** The presentation worker bundle inside `bundleDirectory`. */
  presentationWorkerFile: string;
  /** The renderer's `index.html`. */
  rendererEntry: string;
}

/**
 * Where the host's native helpers, media engine, fonts and bundles live, for an app that ships the layout the host's
 * `extraResources` define (`media-engine/`, `application-audio/`, `zoom-sdk/`, `presentation-fonts/`).
 * Both LumaStream and LumaCast resolve through this so the packaged and development layouts stay in one place.
 */
export function resolveStreamHostResources(options: StreamHostResourceOptions): StreamHostResources {
  const { packaged, resourcesPath, hostRoot, platform } = options;
  // Windows ships the .NET WASAPI process-loopback helper; macOS ships the Objective-C Core Audio tap helper.
  // Other platforms get a path that never exists, so the helper reports a clear spawn failure instead of crashing startup.
  const helperName = applicationAudioHelperFilename(platform) ?? 'unsupported-audio-helper';
  const audioHelper = packaged
    ? path.join(resourcesPath, 'application-audio', helperName)
    : path.join(hostRoot, 'native', platform === 'darwin' ? path.join('audio-tap', 'build') : path.join('audio-loopback', 'publish'), helperName);
  return {
    mediaEngine: { vendorDirectory: path.join(hostRoot, 'vendor') },
    audioHelper,
    zoomSdk: { developmentAddonDirectory: path.join(hostRoot, 'native', 'zoom', 'build', 'Release') },
    presentationFonts: packaged ? path.join(resourcesPath, 'presentation-fonts') : undefined,
    presentationWorker: path.join(options.bundleDirectory, options.presentationWorkerFile),
    ndiHost: path.join(options.bundleDirectory, options.ndiHostFile),
    rendererEntry: options.rendererEntry,
  };
}
