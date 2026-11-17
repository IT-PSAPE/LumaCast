import { Button, Modal } from '@lumacast/ui';
import { LumaCastPanel } from '@renderer/components/layout/panel';
import { ItemIcon } from '../../components/display/entity-icon';

interface CreateLyricDialogProps {
  isBusy: boolean;
  isOpen: boolean;
  onClose: () => void;
  onCreateEditableLyric: () => void;
  onCreateEmptyLyric: () => void;
}

export function CreateLyricDialog({ isBusy, isOpen, onClose, onCreateEditableLyric, onCreateEmptyLyric }: CreateLyricDialogProps) {
  if (!isOpen) return null;

  function handleClose() {
    if (isBusy) return;
    onClose();
  }

  return (
    <Modal
      open
      onClose={handleClose}

      size="md"
      className="max-w-2xl"
    ><Modal.Header><Modal.Title>Create lyric</Modal.Title></Modal.Header>
      <div data-ui-region="create-lyric-dialog" className="min-h-0 flex-1 overflow-y-auto bg-surface-floating px-6 py-6">
        <LumaCastPanel.Root className="justify-between rounded-container border border-primary bg-secondary p-6">
          <div className="flex flex-col gap-5">
            <div className="flex h-12 w-12 items-center justify-center rounded-container border border-primary bg-primary text-secondary">
              <ItemIcon entity="lyric" size={22} strokeWidth={1.75} />
            </div>
            <div className="space-y-2">
              <h2 className="m-0 text-xl font-semibold text-primary">Lyric</h2>
              <p className="m-0 max-w-xl text-sm text-secondary">
                Start with one slide, or open the lyric editor and generate slides when you save.
              </p>
            </div>
          </div>
          <div className="pt-6">
            <div className="flex flex-wrap gap-2">
              <Button variant="ghost" onClick={onCreateEmptyLyric} disabled={isBusy} className="px-3 py-2 text-sm">
                Empty
              </Button>
              <Button variant="success" onClick={onCreateEditableLyric} disabled={isBusy} className="px-3 py-2 text-sm">
                Edit
              </Button>
            </div>
          </div>
        </LumaCastPanel.Root>
      </div>
    </Modal>
  );
}
