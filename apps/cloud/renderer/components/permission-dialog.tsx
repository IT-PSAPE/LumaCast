import { Modal, Button } from "@lumacast/ui";
import type { SuiteAppDescriptor } from "@lumacast/suite";

interface PermissionDialogProps {
  open: boolean;
  descriptor: SuiteAppDescriptor | null;
  onAllow: () => void;
  onNotNow: () => void;
  busy?: boolean;
}

const PERMITTED_ACTIONS = ["Install", "Update", "Downgrade", "Remove", "Open"];

export function PermissionDialog({
  open,
  descriptor,
  onAllow,
  onNotNow,
  busy = false,
}: PermissionDialogProps) {
  if (!descriptor) return null;

  return (
    <Modal
      open={open}
      onClose={onNotNow}

    ><Modal.Header><Modal.Title>{`Allow LumaCloud to manage ${descriptor.productName}?`}</Modal.Title></Modal.Header>
      <p className="text-body-md text-secondary">{descriptor.bundleId}</p>
      <ul className="mt-3 list-disc space-y-1 pl-5 text-body-md text-secondary">
        {PERMITTED_ACTIONS.map((action) => (
          <li key={action}>{action}</li>
        ))}
      </ul>
      <div className="mt-6 flex justify-end gap-2">
        <Button variant="ghost" onClick={onNotNow}>
          Not now
        </Button>
        <Button variant="primary" disabled={busy} onClick={onAllow}>
          {busy ? "Allowing…" : "Allow"}
        </Button>
      </div>
    </Modal>
  );
}
