import { Field, Heading, Modal, Separator, Switch } from '@lumacast/ui';
import { AssistantSettings } from '../assistant';
import { useSession } from '../state/context';
import { useFlux } from '../state/store';

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const advance = useFlux((state) => state.prefs.advance);
  return (
    <Modal open onClose={onClose} size="lg" className="max-w-[43rem]">
      <Modal.Header>
        <Modal.Title>Settings</Modal.Title>
      </Modal.Header>
      <Modal.Body className="flex flex-col gap-6 overflow-y-auto px-6 py-5">
        <section aria-label="Library" className="flex flex-col gap-3">
          <Heading.sm as="h2">Library</Heading.sm>
          <Field labelPlacement="inline" className="justify-between gap-3">
            <Field.Label>P and X go to the next photo</Field.Label>
            <Switch checked={advance} onCheckedChange={(next) => session.setPrefs({ advance: next })} />
          </Field>
        </section>
        <Separator />
        <section aria-label="Assistant" className="flex flex-col gap-5">
          <Heading.sm as="h2">Assistant</Heading.sm>
          <AssistantSettings />
        </section>
      </Modal.Body>
    </Modal>
  );
}
