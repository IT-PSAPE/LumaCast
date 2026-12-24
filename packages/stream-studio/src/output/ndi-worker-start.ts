const WORKER_START_TIMEOUT_MS = 3_000;

/** Resolves once the worker reports ready. Null when it cannot run: some Chromium environments cannot start a file-based one. */
export async function startNdiWorker(create: () => Worker): Promise<Worker | null> {
  if (typeof Worker !== 'function') return null;
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const started = create();
    worker = started;
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('The NDI worker did not start.')), WORKER_START_TIMEOUT_MS);
      started.onmessage = () => resolve();
      started.onerror = (event) => { event.preventDefault(); reject(new Error(event.message)); };
    });
    return started;
  } catch {
    worker?.terminate();
    return null;
  } finally { clearTimeout(timer); }
}
