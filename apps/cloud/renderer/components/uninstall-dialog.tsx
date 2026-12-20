import { useState } from "react";
import { Body, Button, Checkbox, Modal } from "@lumacast/ui";
import type { SuiteAppDescriptor } from "@lumacast/suite";

interface UninstallDialogProps {
  open: boolean;
  descriptor: SuiteAppDescriptor | null;
  installedVersion: string | null;
  onClose: () => void;
  onConfirm: (removeUserData: boolean) => void;
}

export function UninstallDialog({ open, descriptor, installedVersion, onClose, onConfirm }: UninstallDialogProps) {
  const [removeUserData, setRemoveUserData] = useState(false);

  if (!descriptor) return null;

  return (
    <Modal open={open} onClose={onClose} size="sm" role="alertdialog">
      <Modal.Header><Modal.Title>{`Remove ${descriptor.productName} ${installedVersion ?? ""}?`.trim()}</Modal.Title></Modal.Header>
      <Modal.Body className="flex flex-col gap-3 px-4 py-4">
        <Body.md tone="secondary">This can&rsquo;t be undone.</Body.md>
        <Checkbox label="Also delete its data" checked={removeUserData} onCheckedChange={setRemoveUserData} />
      </Modal.Body>
      <Modal.Footer>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="danger" onClick={() => onConfirm(removeUserData)}>Remove</Button>
      </Modal.Footer>
    </Modal>
  );
}
