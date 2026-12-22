import type { AppSnapshot, MediaLibraryProgress } from '@lumacast/protocol';
import type { MediaDerivativeService } from './media-derivatives';
import type { MediaLibraryAdoptionRepository, MediaLibraryService } from './media-library';

export interface MediaAdoptionOptions {
  mediaLibrary: Pick<MediaLibraryService, 'adoptExistingAssets'>;
  mediaDerivatives: Pick<MediaDerivativeService, 'scheduleBatch'>;
  repo: MediaLibraryAdoptionRepository & { getSnapshot(): Promise<AppSnapshot> };
  onProgress(progress: MediaLibraryProgress): void;
  isWindowGone(): boolean;
}

/**
 * The background pass that copies older media into the library and then fills
 * the thumbnail cache. It writes to whichever project is open, so a session has
 * to be able to finish or stop it before it changes which one that is.
 */
export class MediaAdoption {
  private running: Promise<void> | null = null;
  private stopped = false;

  constructor(private readonly options: MediaAdoptionOptions) {}

  start(): void {
    this.stopped = false;
    this.running ??= this.pass().finally(() => { this.running = null; });
  }

  /** Resolves when everything that can be copied has been, or the pass was stopped. */
  async finish(): Promise<void> {
    await this.running;
    if (this.stopped) return;
    this.start();
    await this.running;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.running;
  }

  private isCancelled(): boolean {
    return this.stopped || this.options.isWindowGone();
  }

  private async pass(): Promise<void> {
    const { mediaLibrary, mediaDerivatives, repo, onProgress } = this.options;
    try {
      await mediaLibrary.adoptExistingAssets(repo, { onProgress, isCancelled: () => this.isCancelled() });
    } catch (error) {
      // A failed adoption pass must never take down the app; the assets
      // it would have adopted simply stay on their original paths.
      console.error('[MediaLibrary] Background adoption pass failed', error);
    }

    // Legacy projects and cleared caches have no derivative manifest.
    // Queue every current asset after adoption so any repointed source
    // is fingerprinted at its final managed-library location. The
    // derivative service deduplicates work and admits at most three
    // background jobs at a time.
    if (this.isCancelled()) return;
    try {
      const snapshot = await repo.getSnapshot();
      if (!this.isCancelled()) mediaDerivatives.scheduleBatch(snapshot.mediaAssets.map((asset) => asset.id));
    } catch (error) {
      console.error('[MediaDerivatives] Background startup backfill failed', error);
    }
  }
}
