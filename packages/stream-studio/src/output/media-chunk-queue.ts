// MediaRecorder chunks form one continuous container stream. Dropping an
// arbitrary chunk and continuing would corrupt the remainder of the stream.
// Bound the queue and stop the producer when the consumer cannot keep up.
const MAX_CHUNK_BYTES = 16 * 1024 * 1024;
const MAX_PENDING_BYTES = 32 * 1024 * 1024;
const MAX_PENDING_CHUNKS = 16;

/** More media came than the consumer could take. */
export class MediaBacklogError extends Error {}

export class MediaChunkQueue {
  private tail: Promise<void> = Promise.resolve();
  private pendingBytes = 0;
  private pendingChunks = 0;
  private failed = false;
  private writeFailed = false;

  enqueue(
    chunk: Blob,
    write: (chunk: Blob) => Promise<void>,
    onFailure: (error: unknown) => void,
    onSettled?: () => void,
  ): boolean {
    if (this.failed || chunk.size === 0) return false;
    if (chunk.size > MAX_CHUNK_BYTES || this.pendingBytes + chunk.size > MAX_PENDING_BYTES
      || this.pendingChunks >= MAX_PENDING_CHUNKS) {
      this.failed = true;
      const reason = chunk.size > MAX_CHUNK_BYTES ? 'A media chunk exceeded the supported size.' : 'Media writes could not keep up with capture.';
      onFailure(new MediaBacklogError(`${reason} The output was stopped to preserve the captured data.`));
      return false;
    }
    this.pendingBytes += chunk.size;
    this.pendingChunks += 1;
    this.tail = this.tail.then(async () => {
      if (!this.writeFailed) await write(chunk);
    }).catch((error: unknown) => {
      this.writeFailed = true;
      if (!this.failed) {
        this.failed = true;
        onFailure(error);
      }
    }).finally(() => {
      this.pendingBytes -= chunk.size;
      this.pendingChunks -= 1;
      onSettled?.();
    });
    return true;
  }

  /** Wait for all chunks accepted before this call, including the final chunk. */
  drain(): Promise<void> { return this.tail; }
}
