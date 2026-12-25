import { watch, type FSWatcher } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import type { Photo } from "@lumacast/photo-model";
import type { PhotoEngine } from "@lumacast/photo-imaging";
import { each } from "./each.js";
import { sameInPlace } from "./identity.js";
import type { PhotoService } from "./service.js";

const CHECK_AT_ONCE = 32;
const SETTLE_MS = 300;
const MAX_FOLDERS = 400;
const LOOK_AGAIN_MS = 4000;

const driveOf = (path: string) => stat(path).then((info) => info.dev, () => undefined);
const systemDrive = () => driveOf(homedir());

/** Told to the photo as it is when its turn comes. */
type Finding = (photo: Photo) => Partial<Photo>;
const gone: Finding = () => ({ missing: true });
const here: Finding = () => ({ missing: undefined });

/**
 * Notices originals that go and come back. Folders of the photos are watched on
 * the drive of the system only: a watched folder keeps Windows from ejecting its
 * drive. Of each shoot on another drive one photo is looked at every few seconds,
 * and a few of one that is missing. Everything is checked again when the window
 * gets the focus.
 */
export class OriginalsWatch {
  private readonly watchers = new Map<string, FSWatcher>();
  /** Folders not to watch: on another drive, or being asked about. */
  private readonly unwatched = new Set<string>();
  private readonly touched = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private again: ReturnType<typeof setTimeout> | undefined;
  /** Shoots on the drive of the system, which does not go away. */
  private readonly fixed = new Set<string>();
  /** Files at the place of a missing photo that were not it, by path; they need no second look. */
  private readonly strangers = new Map<string, string>();
  private closed = false;
  private readonly sync = () => this.watchFolders();
  constructor(
    private readonly service: PhotoService,
    private readonly engine: Pick<PhotoEngine, "inspect">,
    private readonly lookAgainMs = LOOK_AGAIN_MS,
  ) {
    service.on("change", this.sync);
  }

  /** Looks at the originals (all, or the given ones) and notes which are missing. Returns the photos that changed. */
  async check(ids?: readonly string[]): Promise<string[]> {
    const photos = ids ? ids.flatMap((id) => (this.service.has(id) ? this.service.photo(id) : [])) : this.service.allPhotos();
    const findings = new Map<string, { path: string; news: Finding }>();
    await each(photos, CHECK_AT_ONCE, async (photo) => {
      const news = await this.look(photo);
      if (news) findings.set(photo.id, { path: photo.path, news });
    });
    if (!findings.size) return [];
    // A photo found elsewhere in the meantime wins over a stale answer.
    return this.service.learn(findings.keys(), (photo) => {
      const finding = findings.get(photo.id)!;
      return finding.path === photo.path ? finding.news(photo) : null;
    });
  }
  /** Whether the file at the photo's place is that photo, looked up now. */
  async holds(photo: Photo): Promise<boolean> {
    const news = await this.look(photo);
    const missing = news ? news(photo).missing : photo.missing;
    if (missing) void this.check([photo.id]).catch(() => {});
    return !missing;
  }
  private async look(photo: Photo): Promise<Finding | null> {
    const file = await stat(photo.path).catch(() => null);
    const lost = photo.missing ? null : gone;
    this.strangers.delete(photo.path);
    if (!file?.isFile()) return lost;
    const now = { path: photo.path, name: photo.name, size: file.size, modifiedAt: file.mtime.toISOString() };
    if (now.size === photo.size && now.modifiedAt === photo.modifiedAt) return photo.missing ? here : null;
    // Changed: saved again by another program, or another photo under a name the camera used before.
    const capturedAt = await this.engine.inspect(photo.path).then((info) => info.metadata?.Captured ?? null, () => undefined);
    if (capturedAt === undefined || !sameInPlace(photo, { ...now, capturedAt })) {
      this.strangers.set(photo.path, now.size + now.modifiedAt);
      return lost;
    }
    return ({ revision }) => ({ missing: undefined, size: now.size, modifiedAt: now.modifiedAt, measures: undefined, revision: revision + 1 });
  }

  /** One look at the drives; again later while there is one to look at. */
  private async lookAgain() {
    const shoots = new Map<string, Photo[]>();
    for (const photo of this.service.allPhotos()) {
      const known = shoots.get(photo.shootId);
      if (known) known.push(photo);
      else shoots.set(photo.shootId, [photo]);
    }
    const home = await systemDrive();
    const news: string[] = [];
    let more = false;
    for (const [id, photos] of shoots) {
      const here = photos.find((photo) => !photo.missing);
      if (here && this.fixed.has(id)) continue;
      const samples = here ? [here] : new Set([photos[0]!, photos[photos.length >> 1]!, photos.at(-1)!]);
      let found = false;
      for (const { path } of samples) {
        const file = await stat(path).catch(() => null);
        if (!file || (!here && this.strangers.get(path) === file.size + file.mtime.toISOString())) continue;
        found = true;
        if (here && file.dev === home) this.fixed.add(id);
        break;
      }
      if (found !== Boolean(here)) news.push(...photos.map((photo) => photo.id));
      if (!this.fixed.has(id) || !here) more = true;
    }
    if (news.length) await this.check(news);
    return more;
  }
  private lookAgainLater() {
    if (this.closed || this.again) return;
    this.again = setTimeout(() => {
      void this.lookAgain().catch(() => true).then((more) => {
        this.again = undefined;
        if (more) this.lookAgainLater();
      });
    }, this.lookAgainMs);
    this.again.unref?.();
  }

  watchFolders() {
    if (this.closed) return;
    this.lookAgainLater();
    const folders = new Set<string>();
    for (const photo of this.service.allPhotos().reverse()) {
      if (folders.size >= MAX_FOLDERS) break;
      folders.add(photo.folder);
    }
    for (const [folder, watcher] of this.watchers)
      if (!folders.has(folder)) {
        watcher.close();
        this.watchers.delete(folder);
      }
    for (const folder of this.unwatched) if (!folders.has(folder)) this.unwatched.delete(folder);
    for (const folder of folders) if (!this.watchers.has(folder) && !this.unwatched.has(folder)) void this.watchFolder(folder);
  }
  private async watchFolder(folder: string) {
    this.unwatched.add(folder);
    const [drive, home] = await Promise.all([driveOf(folder), systemDrive()]);
    // A folder that is not there is asked about again.
    if (drive !== undefined && drive !== home) return;
    if (!this.unwatched.delete(folder) || this.closed || drive === undefined || this.watchers.has(folder)) return;
    try {
      const watcher = watch(folder, { persistent: false }, () => this.touch(folder));
      watcher.on("error", () => {
        watcher.close();
        this.watchers.delete(folder);
        this.touch(folder);
      });
      this.watchers.set(folder, watcher);
    } catch {
      /* The folder is gone or cannot be watched; the check on focus covers it. */
    }
  }
  private touch(folder: string) {
    this.touched.add(folder);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const folders = new Set(this.touched);
      this.touched.clear();
      void this.check(this.service.allPhotos().filter((photo) => folders.has(photo.folder)).map((photo) => photo.id))
        // A folder that went away takes its watcher with it; look for it again.
        .then(async () => {
          for (const gone of folders)
            if (!(await stat(gone).catch(() => null))) {
              this.watchers.get(gone)?.close();
              this.watchers.delete(gone);
            }
        })
        .catch(() => {});
    }, SETTLE_MS);
    this.timer.unref?.();
  }
  close() {
    this.closed = true;
    clearTimeout(this.timer);
    clearTimeout(this.again);
    this.service.off("change", this.sync);
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
  }
}
