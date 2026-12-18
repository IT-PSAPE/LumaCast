import { useEffect, useRef } from 'react';
import { castApi } from '@renderer/runtime/cast-gateway';
import { isBundlePath, useBundleImport } from './bundle-import';
import { ExportDialogHost } from './export-dialog';
import { ImportDialog } from './import-dialog';

/**
 * The whole window takes a dropped .cst file and imports it. Other files are
 * left to the drop zone under the pointer (a media library takes its media).
 */
export function BundleTransferHost() {
  const { actions } = useBundleImport();
  const importFile = useRef(actions.importFile);
  importFile.current = actions.importFile;

  useEffect(() => {
    function handleDrop(event: DragEvent) {
      const file = Array.from(event.dataTransfer?.files ?? []).find((candidate) => isBundlePath(candidate.name));
      if (!file) return;
      event.preventDefault();
      // Reading the path also lets main open this one dropped file.
      const filePath = castApi.getPathForFile(file);
      if (filePath) void importFile.current(filePath);
    }
    window.addEventListener('drop', handleDrop);
    return () => window.removeEventListener('drop', handleDrop);
  }, []);

  return (
    <>
      <ImportDialog />
      <ExportDialogHost />
    </>
  );
}
