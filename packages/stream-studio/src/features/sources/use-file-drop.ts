import { useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import type { FileDropTarget } from './file-drop-target';

type FileDragEvent = ReactDragEvent<HTMLElement>;
type FileDropHandler = (files: File[], target: FileDropTarget) => void | Promise<void>;

function hasFiles(event: FileDragEvent): boolean {
  const types = Array.from(event.dataTransfer.types);
  return types.includes('Files') || event.dataTransfer.files.length > 0;
}

export function useFileDrop(params: {
  target: FileDropTarget | null;
  onDropFiles: FileDropHandler;
  disabled?: boolean;
}) {
  const [isDragActive, setDragActive] = useState(false);
  const dragDepth = useRef(0);

  const onDragEnter = (event: FileDragEvent) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (params.disabled || !params.target) return;
    dragDepth.current += 1;
    setDragActive(true);
  };

  const onDragOver = (event: FileDragEvent) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (!params.disabled && params.target) event.dataTransfer.dropEffect = 'copy';
  };

  const onDragLeave = (event: FileDragEvent) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragActive(false);
  };

  const onDrop = (event: FileDragEvent) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragActive(false);
    const files = Array.from(event.dataTransfer.files);
    const target = params.target;
    if (files.length === 0 || params.disabled || !target) return;
    void params.onDropFiles(files, { ...target });
  };

  return {
    isDragActive,
    onDragEnter,
    onDragOver,
    onDragLeave,
    onDrop,
  };
}
