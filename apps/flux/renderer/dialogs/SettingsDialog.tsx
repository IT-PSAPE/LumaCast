import { Cpu, FolderOpen, Gear, Keyboard, DownloadSimple, PlugsConnected, Robot, ShieldCheck, type Icon } from '@phosphor-icons/react';
import { Field, Label, ListRow, Modal, Panel, Switch } from '@lumacast/ui';
import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { AssistantSettings } from '../assistant';
import { useSession } from '../state/context';
import { folderProblem } from '../state/problem';
import { useFlux, type SettingsPage } from '../state/store';
import { CopyFolder } from './CopyFolder';
import { ShortcutsPage } from './ShortcutsPage';

type Entry = readonly [page: SettingsPage, label: string, icon: Icon];
const GROUPS: readonly (readonly [string, readonly Entry[]])[] = [
  [
    'Library',
    [
      ['general', 'General', Gear],
      ['import', 'Import', DownloadSimple],
      ['shortcuts', 'Shortcuts', Keyboard],
    ],
  ],
  [
    'Assistant',
    [
      ['providers', 'Providers', Cpu],
      ['chat', 'Chat', Robot],
      ['permissions', 'Permissions', ShieldCheck],
      ['folders', 'Folders', FolderOpen],
      ['apps', 'Other apps', PlugsConnected],
    ],
  ],
];

type Own = 'general' | 'import' | 'shortcuts';
/** The other pages come from the assistant. */
const isOwn = (page: SettingsPage): page is Own => page === 'general' || page === 'import' || page === 'shortcuts';

/** Most of the window, laid out like the settings in Cast. */
export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const page = useFlux((state) => state.settingsPage);
  const current = useRef<HTMLElement>(null);
  const advance = useFlux((state) => state.prefs.advance);
  const title = GROUPS.flatMap(([, entries]) => entries).find(([id]) => id === page)![1];
  const pages: Record<Own, ReactNode> = {
    general: (
      <Field labelPlacement="inline" className="justify-between gap-3">
        <Field.Label>P and X go to the next photo</Field.Label>
        <Switch checked={advance} onCheckedChange={(next) => session.setPrefs({ advance: next })} />
      </Field>
    ),
    import: <CardFolder />,
    shortcuts: <ShortcutsPage />,
  };
  return (
    <Modal open onClose={onClose} size="lg" initialFocus={current} className="h-[min(85vh,56rem)] max-h-none w-[min(85vw,76rem)]">
      <Modal.Header>
        {/* In line with the names of the groups below it. */}
        <Modal.Title className="pl-1">Settings</Modal.Title>
      </Modal.Header>
      <Modal.Body className="flex min-h-0">
        <div className="w-60 shrink-0">
          <Panel divider="end">
            <Panel.Body padded>
              <nav aria-label="Settings" className="flex w-full flex-col gap-1">
                {GROUPS.map(([label, entries]) => (
                  <Group key={label} label={label} entries={entries} page={page} current={current} onOpen={session.openSettings} />
                ))}
              </nav>
            </Panel.Body>
          </Panel>
        </div>
        <main key={page} className="min-w-0 flex-1 overflow-y-auto px-6 py-5">
          {/* As wide as the assistant's pages. */}
          <div className="flex max-w-190 flex-col gap-6">
            <header className="border-b border-primary pb-4">
              <h2 className="text-label-md font-semibold text-primary">{title}</h2>
            </header>
            {isOwn(page) ? pages[page] : <AssistantSettings part={page} />}
          </div>
        </main>
      </Modal.Body>
    </Modal>
  );
}

function Group({
  label,
  entries,
  page,
  current,
  onOpen,
}: {
  label: string;
  entries: readonly Entry[];
  page: SettingsPage;
  current: Ref<HTMLElement>;
  onOpen: (page: SettingsPage) => void;
}) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-1">
      <Label.sm id={id} tone="muted" className="px-2 pt-3 pb-1">
        {label}
      </Label.sm>
      {entries.map(([name, words, Glyph]) => (
        <ListRow
          key={name}
          surfaceRef={page === name ? current : undefined}
          as="button"
          density="compact"
          selected={page === name}
          onClick={() => onOpen(name)}
        >
          <ListRow.Leading>
            <Glyph className="size-icon-md" aria-hidden="true" />
          </ListRow.Leading>
          <ListRow.Content>
            <Label.md>{words}</Label.md>
          </ListRow.Content>
        </ListRow>
      ))}
    </div>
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
