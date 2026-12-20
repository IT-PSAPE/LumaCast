import { copyZoomVideoFrame } from './zoom-video-frame';

interface FrameRequest {
  frame: VideoFrame;
  width: number;
  height: number;
  output: ArrayBuffer | null;
}

// This module runs in a dedicated worker. Its packed readback stays there
// between frames, and the I420 buffer is transferred back to the renderer.
const worker = self as unknown as {
  onmessage: (event: MessageEvent<FrameRequest>) => void;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};
let packed: ArrayBuffer | null = null;

worker.onmessage = (event) => {
  const { frame, width, height, output } = event.data;
  void (async () => {
    try {
      const converted = await copyZoomVideoFrame(frame, width, height, packed, output);
      packed = converted.packed;
      worker.postMessage({ output: converted.output }, [converted.output]);
    } catch (error) {
      worker.postMessage({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      frame.close();
    }
  })();
};
