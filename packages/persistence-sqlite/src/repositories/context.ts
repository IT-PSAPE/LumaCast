import type { SqliteDatabase } from '../sqlite';
import type { AutomationApi, AutomationInternals } from './automation';
import type { BackupApi, BackupInternals } from './backup';
import type { BundlesApi, BundlesInternals } from './bundles';
import type { ElementsApi } from './elements';
import type { ItemsApi, ItemsInternals } from './items';
import type { MediaApi, MediaInternals } from './media';
import type { OrderingInternals } from './ordering';
import type { OverlaysStagesApi, OverlaysStagesInternals } from './overlays-stages';
import type { PlaylistsApi, PlaylistsInternals } from './playlists';
import type { ProjectionsApi, ProjectionsInternals } from './projections';
import type { SeedInternals } from './seed';
import type { SlideTagsApi, SlideTagsInternals } from './slide-tags';
import type { SlideReadsInternals } from './slide-reads';
import type { SlidesApi, SlidesInternals } from './slides';
import type { SnapshotApi, SnapshotInternals } from './snapshot';
import type { ThemesApi, ThemesInternals } from './themes';
import type { TimersApi, TimersInternals } from './timers';

/** Mutable connection state shared by every repository method group. */
export interface RepositoryState {
  db: SqliteDatabase;
  patchVersion: number;
  readonly dbPath: string;
  closed: boolean;
}

/** The public repository surface, one interface per aggregate module. */
export type RepositoryApi =
  AutomationApi
  & SnapshotApi
  & ProjectionsApi
  & BackupApi
  & BundlesApi
  & PlaylistsApi
  & ThemesApi
  & ItemsApi
  & SlidesApi
  & ElementsApi
  & MediaApi
  & SlideTagsApi
  & TimersApi
  & OverlaysStagesApi;

/** Cross-module helpers; never exposed on the public `CastRepository` type. */
export type RepositoryInternals =
  AutomationInternals
  & SnapshotInternals
  & OrderingInternals
  & ProjectionsInternals
  & BackupInternals
  & BundlesInternals
  & PlaylistsInternals
  & ThemesInternals
  & ItemsInternals
  & SlidesInternals
  & SlideReadsInternals
  & MediaInternals
  & SlideTagsInternals
  & TimersInternals
  & OverlaysStagesInternals
  & SeedInternals;

/** What a method body sees as `this`: state, public API, and internals. */
export type RepositoryContext = RepositoryState & RepositoryApi & RepositoryInternals & { close(): void };
