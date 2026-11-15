import { Worker } from "node:worker_threads";
import { stat } from "node:fs/promises";
import { ByteCache } from "./cache.js";

export type DecodedRaw = {
  data: Buffer;
  width: number;
  height: number;
  metadata: Record<string, string>;
};
const cache = new ByteCache<DecodedRaw>(128 * 1024 * 1024);
/**
 * Decodes larger than the shared cache (about 42 MP and up) would otherwise be
 * decoded again on every preview re-edge. The most recent one is kept in a
 * single dedicated slot (replaced by the next large decode, never accumulated),
 * so memory stays bounded by the slot limit; anything bigger is not retained.
 */
export const LARGE_DECODE_SLOT_LIMIT = 768 * 1024 * 1024;
let largeSlot: { key: string; value: DecodedRaw } | undefined;
const pending = new Map<string, Promise<DecodedRaw>>();
let rawDecoderEntry: URL | string | undefined;
/**
 * Points RAW decoding at an app-supplied decoder worker. The default is the
 * package's own `raw-decoder.mjs`, which is a self-contained Node worker and
 * never imports app code. An app that bundles its own RAW worker (and a main
 * process decoding outside a render worker) sets it once at startup.
 */
export function configureRawDecoder(workerEntry: URL | string) {
  rawDecoderEntry = workerEntry;
}
function rawDecoder(): URL | string {
  return rawDecoderEntry ?? new URL("./raw-decoder.mjs", import.meta.url);
}
export async function decodeRaw(file: string): Promise<DecodedRaw> {
  const s = await stat(file);
  const key = `${file}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
  const cached = cache.get(key) ?? (largeSlot?.key === key ? largeSlot.value : undefined);
  if (cached) return cached;
  const existing = pending.get(key);
  if (existing) return existing;
  const work = new Promise<DecodedRaw>((resolve, reject) => {
    const worker = new Worker(rawDecoder(), {
      workerData: file,
      execArgv: [],
    });
    const timer = setTimeout(() => {
      reject(new Error("RAW decoding timed out after 120 seconds"));
      void worker.terminate();
    }, 120_000);
    worker.once(
      "message",
      (
        result: Omit<DecodedRaw, "data"> & {
          data?: Uint8Array;
          error?: string;
        },
      ) => {
        clearTimeout(timer);
        void worker.terminate();
        if (result.error) reject(new Error(result.error));
        else if (result.data) {
          // raw-decoder transfers this ArrayBuffer to us, so it is exclusively
          // owned here. Wrap it as a Buffer view instead of copying the full
          // developed RGB image (often tens or hundreds of megabytes).
          const { data } = result;
          const buffer =
            data.buffer instanceof ArrayBuffer &&
            data.byteOffset === 0 &&
            data.byteLength === data.buffer.byteLength
              ? Buffer.from(data.buffer)
              : Buffer.from(data);
          resolve({
            ...result,
            data: buffer,
          });
        } else reject(new Error("RAW decoder returned no image data"));
      },
    );
    worker.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    worker.once("exit", () => {
      clearTimeout(timer);
      reject(new Error("RAW decoder exited before returning an image"));
    });
  });
  pending.set(key, work);
  try {
    const decoded = await work;
    if (decoded.data.byteLength > 128 * 1024 * 1024) {
      largeSlot =
        decoded.data.byteLength <= LARGE_DECODE_SLOT_LIMIT ? { key, value: decoded } : undefined;
    } else cache.set(key, decoded, decoded.data.byteLength);
    return decoded;
  } finally {
    pending.delete(key);
  }
}
