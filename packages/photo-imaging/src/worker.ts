import { parentPort } from "node:worker_threads";
import type { RenderWorkerRequest, RenderWorkerResponse } from "./worker-protocol.js";
import { inspectImage, renderImage } from "./render.js";

if (!parentPort) throw new Error("worker.ts must be run as a worker thread");

parentPort.on(
  "message",
  (msg: RenderWorkerRequest) => void (async () => {
    try {
      const response: RenderWorkerResponse =
        msg.type === "inspect"
          ? {
              id: msg.id,
              type: "inspected",
              info: await inspectImage(msg.filePath),
            }
          : {
              id: msg.id,
              type: "rendered",
              buf: await renderImage(msg.filePath, msg.recipe, msg.options),
            };
      parentPort!.postMessage(response);
    } catch (err) {
      parentPort!.postMessage({
        id: msg.id,
        type: "error",
        error: (err as Error).message || String(err),
      } satisfies RenderWorkerResponse);
    }
  })(),
);

parentPort.postMessage({ type: "ready" } satisfies RenderWorkerResponse);
