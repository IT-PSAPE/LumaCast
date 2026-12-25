import { Button } from '@lumacast/ui';
import { FolderOpen } from '@phosphor-icons/react';

/** Two parts are enough to know a folder by: "Pictures/LumaFlux". */
const shortPath = (path: string) => path.split(/[\\/]/).filter(Boolean).slice(-2).join('/');

/** Where photos from a memory card are copied to. */
export function CopyFolder({ folder, onChange }: { folder: string; onChange: (folder: string) => void }) {
  async function choose() {
    const chosen = await window.lumaflux.chooseDirectory().catch(() => null);
    if (chosen) onChange(chosen);
  }
  return (
    <div className="flex min-w-0 items-center gap-2">
      <FolderOpen aria-hidden="true" className="size-icon-md shrink-0 text-secondary" />
      <span title={folder} className="min-w-0 truncate text-body-md text-primary">
        {shortPath(folder)}
      </span>
      <Button className="ml-auto shrink-0" label="Change the folder" onClick={() => void choose()}>
        Change
      </Button>
    </div>
  );
}
