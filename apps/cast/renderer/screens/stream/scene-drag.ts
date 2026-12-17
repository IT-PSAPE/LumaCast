const SCENE_DRAG_TYPE = 'application/x-lumacast-stream-scene';

/** Marks a drag as carrying a Stream scene, so the playlist's scene list can take it. */
export function writeSceneDragData(transfer: DataTransfer, sceneId: string): void {
  transfer.setData(SCENE_DRAG_TYPE, sceneId);
  transfer.effectAllowed = 'copy';
}

export function hasSceneDragData(transfer: DataTransfer): boolean {
  return Array.from(transfer.types).includes(SCENE_DRAG_TYPE);
}

export function readSceneDragData(transfer: DataTransfer): string | null {
  return transfer.getData(SCENE_DRAG_TYPE) || null;
}
