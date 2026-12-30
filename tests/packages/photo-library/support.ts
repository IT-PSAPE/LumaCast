import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach } from "vitest";
import type { PhotoEngine } from "@lumacast/photo-imaging";
import { Commands, PhotoService } from "@lumacast/photo-library";
import type { AutoLight, PhotoMeasures } from "@lumacast/photo-model";
import type { PhotoCommand } from "../../../apps/flux/shared/photo-command";

/** What a made-up photo file says about itself. `pad` changes its size. */
type Shot = { taken?: string; pad?: number; measures?: Partial<PhotoMeasures> };

export const measures = (some: Partial<PhotoMeasures> = {}): PhotoMeasures => ({
  sharpness: 70, brightness: 0.4, blackShare: 0.01, whiteShare: 0.01, faces: [], tilt: null, fingerprint: "0f0f0f0f0f0f0f0f", ...some,
});
export const autoLight: AutoLight = { exposure: 0.4, contrast: 6, highlights: -20, shadows: 15, whites: 0, blacks: 0, vibrance: 8 };

const read = async (file: string): Promise<Shot> => JSON.parse(await readFile(file, "utf8"));
/** Reads the made-up files `Library.shot` writes; pictures are never looked at. */
export function fakeEngine(over: Partial<PhotoEngine> = {}): PhotoEngine {
  return {
    async inspect(file) {
      const text = await readFile(file, "utf8");
      const { taken } = JSON.parse(text) as Shot;
      return { width: 6000, height: 4000, format: "jpeg", size: Buffer.byteLength(text), ...(taken && { metadata: { Captured: taken } }) };
    },
    measure: async (file) => measures((await read(file)).measures),
    embeddedPreview: async () => null,
    render: async () => ({ width: 2, height: 2, data: new Uint8Array(16) }),
    encode: async (request) => Buffer.from(`${path.basename(request.path)} ${request.format}`),
    stats: async () => { throw new Error("not used"); },
    autoLight: async () => autoLight,
    whiteBalance: async () => ({ temperature: 5, tint: 1 }),
    healSource: async () => [0.1, 0.2],
    close: async () => {},
    ...over,
  };
}

/** Waits for something no event tells of. Only the time limit of the test counts, as in `photosOver`. */
export async function until(done: () => boolean) {
  while (!done()) await new Promise((resolve) => setTimeout(resolve, 5));
}
/** A gate that work waits at until it is opened. */
export function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

/** Moves a file or folder. Windows refuses while a file in it is still being read, so it gets a moment. */
export async function move(from: string, to: string) {
  for (const until = Date.now() + 2000; ; await new Promise((resolve) => setTimeout(resolve, 50))) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (!["EPERM", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "") || Date.now() > until) throw error;
    }
  }
}

const open: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close();
});

export class Library {
  commands!: Commands;
  constructor(readonly directory: string, private readonly engine: PhotoEngine) {}
  static async create(over: Partial<PhotoEngine> = {}, prepare?: (directory: string) => Promise<void>) {
    const directory = await realpath(await mkdtemp(path.join(tmpdir(), "flux-library-")));
    await prepare?.(directory);
    const library = new Library(directory, fakeEngine(over));
    open.push(async () => {
      await library.commands?.close();
      await rm(directory, { recursive: true, force: true });
    });
    await library.start();
    return library;
  }
  async start() {
    this.commands = new Commands(await PhotoService.open(this.file("catalog.json")), this.engine, {
      lookAgainMs: 40, copies: { settingsFile: this.file("copy-folder.json"), folder: this.file("copies") },
    });
    this.commands.originals.watchFolders();
  }
  async reopen() {
    await this.commands.close();
    await this.start();
  }
  file(...parts: string[]) {
    return path.join(this.directory, ...parts);
  }
  async shot(name: string, { pad = 0, ...shot }: Shot = {}) {
    const file = this.file(name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(shot) + " ".repeat(pad));
    return file;
  }
  readonly run: PhotoCommand = (...request) => this.commands.run(request[0], request[1]) as never;
  get state() {
    return this.commands.service.state();
  }
  /** Resolves when there are more photos than this. That takes as long as the disk takes, so only the time limit of the test counts. */
  async photosOver(count: number) {
    while (this.state.photos.length <= count) await once(this.commands.service, "change");
  }
  named(name: string) {
    const found = this.state.photos.filter((photo) => photo.name === name);
    if (found.length !== 1) throw new Error(`${found.length} photos are called ${name}`);
    return found[0]!;
  }
  async edit(name: string, patch: object, editSessionId?: string) {
    const { id, revision } = this.named(name);
    return this.run("apply_batch_edits", { edits: [{ id, expectedRevision: revision, patch }], ...(editSessionId && { editSessionId }) });
  }
}

/** Seconds after nine on the day of the event. */
export const at = (seconds: number) => new Date(Date.UTC(2026, 4, 12, 9, 0, seconds)).toISOString();
