import { Button, Modal, Panel, Paragraph, Title } from '@lumacast/ui';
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
      size="sm"
    >
      <Modal.Header><Modal.Title>Create lyric</Modal.Title></Modal.Header>
      <Modal.Body className="overflow-y-auto p-4">
        <Panel variant="raised" fill={false}>
          <Panel.Body padded className="flex flex-col gap-4">
            <ItemIcon entity="lyric" className="size-icon-lg text-secondary" />
            <div className="flex flex-col gap-1">
              <Title.h6>Lyric</Title.h6>
              <Paragraph.sm tone="secondary">
                Start with one slide, or open the lyric editor and generate slides when you save.
              </Paragraph.sm>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="ghost" onClick={onCreateEmptyLyric} disabled={isBusy}>
                Empty
              </Button>
              <Button variant="success" onClick={onCreateEditableLyric} disabled={isBusy}>
                Edit
              </Button>
            </div>
          </Panel.Body>
        </Panel>
      </Modal.Body>
    </Modal>
  );
}
