import { Field, Heading, Modal, Separator, Switch } from '@lumacast/ui';
import { AssistantSettings } from '../assistant';
import { useEffect, useState } from 'react';
import { useSession } from '../state/context';
import { folderProblem } from '../state/problem';
import { useFlux } from '../state/store';
import { CopyFolder } from './CopyFolder';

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
          <CardFolder />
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

function CardFolder() {
  const [folder, setFolder] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void window.lumaflux
      .command('get_copy_folder')
      .then(setFolder, (problem) => setError(folderProblem(problem) ?? 'The folder could not be read.'));
  }, []);
  async function change(directory: string) {
    try {
      setFolder(await window.lumaflux.command('set_copy_folder', { directory }));
      setError(null);
    } catch (problem) {
      setError(folderProblem(problem) ?? 'Choose another folder.');
    }
  }
  return (
    <div className="flex flex-col gap-1.5">
      <Field labelPlacement="inline" className="min-h-7 justify-between gap-6">
        <Field.Label className="shrink-0">Copy cards to</Field.Label>
        {folder ? <CopyFolder folder={folder} onChange={(next) => void change(next)} /> : null}
      </Field>
      {error ? (
        <Field invalid>
          <Field.Error>{error}</Field.Error>
        </Field>
      ) : null}
    </div>
  );
}
