import { Body, Button, Modal } from "@lumacast/ui";
import type { SuiteAppDescriptor } from "@lumacast/suite";

interface PermissionDialogProps {
  open: boolean;
  descriptor: SuiteAppDescriptor | null;
  onAllow: () => void;
  onNotNow: () => void;
  busy?: boolean;
}

/** Asked the first time LumaCloud acts on an app. */
export function PermissionDialog({ open, descriptor, onAllow, onNotNow, busy = false }: PermissionDialogProps) {
  if (!descriptor) return null;

  return (
    <Modal open={open} onClose={onNotNow} size="sm">
      <Modal.Header><Modal.Title>{`Allow LumaCloud to manage ${descriptor.productName}?`}</Modal.Title></Modal.Header>
      <Modal.Body className="flex flex-col gap-2 px-4 py-4">
        <Body.md tone="secondary">
          {`LumaCloud can then install, update, change the version of, remove and open ${descriptor.productName}.`}
        </Body.md>
        <Body.sm tone="muted">{descriptor.bundleId}</Body.sm>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="ghost" onClick={onNotNow}>Not Now</Button>
        <Button variant="primary" loading={busy} onClick={onAllow}>Allow</Button>
      </Modal.Footer>
    </Modal>
  );
}
