import { useId, type Dispatch, type SetStateAction } from 'react';
import { Field, Modal, Button, TextField  } from '@lumacast/ui';

export interface BrowserSourceDialogProps {
  url: string;
  setUrl: Dispatch<SetStateAction<string>>;
  onSubmit: () => void;
  onClose: () => void;
}

export function BrowserSourceDialog({ url, setUrl, onSubmit, onClose }: BrowserSourceDialogProps) {
  const formId = useId();
  const urlId = useId();
  // TextField does not forward refs; resolve the input by id when Modal asks for initial focus.
  const urlRef = { get current() { return document.getElementById(urlId); } };
  return (
    <Modal
      open
      size="sm"
      className="stream-modal"
      onClose={onClose}
      initialFocus={urlRef}

    ><Modal.Header><Modal.Title>Browser Source</Modal.Title></Modal.Header>
      <form id={formId} onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
        <div className="stream-form-fields"><Field id={urlId}>
          <Field.Label>URL</Field.Label>
          <TextField type="url" placeholder="https://example.com" value={url} onValueChange={setUrl} />
        </Field></div>
      </form>
          <Modal.Footer>{<>
        <Button size="sm" onClick={onClose}>Cancel</Button>
        <Button size="sm" variant="primary" type="submit" form={formId}>Add Source</Button>
      </>}</Modal.Footer>
    </Modal>
  );
}
