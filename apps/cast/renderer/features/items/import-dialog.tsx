import type { BundleConflictAction, BundleImportConnection } from '@lumacast/protocol';
import { Button, Modal, SegmentedControl } from '@lumacast/ui';
import { castApi } from '@renderer/runtime/cast-gateway';
import { bundleFileName, useBundleImport, type ImportReview } from './bundle-import';
import { AskAssistantButton, CONTENT_KIND_LABELS, ConnectionRow, ContentKindIcon, ImportRow, TargetPicker, connectingTitle } from './import-connections';

const ACTIONS: ReadonlyArray<{ value: BundleConflictAction; label: string }> = [
  { value: 'keep-both', label: 'Keep both' },
  { value: 'replace', label: 'Replace' },
  { value: 'skip', label: 'Skip' },
];

function ConflictChoice({ value, onChange, label }: { value: BundleConflictAction | ''; onChange: (action: BundleConflictAction) => void; label: string }) {
  return (
    <SegmentedControl value={value} onValueChange={(next) => onChange(next as BundleConflictAction)} aria-label={label}>
      {ACTIONS.map((action) => <SegmentedControl.Label key={action.value} value={action.value}>{action.label}</SegmentedControl.Label>)}
    </SegmentedControl>
  );
}

/** "Import Riverside Church": shown only when an import needs a choice. Connecting can always wait. */
export function ImportDialog() {
  const { state: { review, busy, error }, actions } = useBundleImport();
  if (!review) return null;
  const { inspection } = review;
  const decisions = Object.values(review.decisions);
  const allValue = decisions.length > 0 && decisions.every((action) => action === decisions[0]) ? decisions[0] : '';
  const title = review.fileName.replace(/\.cst$/i, '');

  return (
    <Modal open onClose={actions.cancel} closeDisabled={busy} size="lg">
      <Modal.Header><Modal.Title>Import {title}</Modal.Title></Modal.Header>
      <Modal.Body className="overflow-y-auto">
        <p className="px-4 py-4 text-body-sm text-secondary">
          {inspection.contentCount} {inspection.contentCount === 1 ? 'item' : 'items'} in this file.
        </p>
        {inspection.conflicts.length > 0 ? (
          <section className="flex flex-col gap-4 px-4 py-4">
            <header className="flex flex-col gap-0.5">
              <h3 className="text-label-md font-semibold text-primary">
                {inspection.conflicts.length === 1 ? '1 item already exists' : `${inspection.conflicts.length} items already exist`}
              </h3>
              <p className="text-body-sm text-secondary">Replace overwrites the one on this computer.</p>
            </header>
            <div className="flex flex-col gap-3">
              {inspection.conflicts.length > 1 ? (
                <div className="flex items-center gap-3">
                  <span className="flex-1 pl-7 text-label-md text-secondary">All</span>
                  <ConflictChoice value={allValue} onChange={actions.setAllDecisions} label="All items" />
                </div>
              ) : null}
              {inspection.conflicts.map((conflict) => (
                <ImportRow key={conflict.key} icon={<ContentKindIcon kind={conflict.kind} />} name={conflict.name} detail={CONTENT_KIND_LABELS[conflict.kind]}>
                  <ConflictChoice value={review.decisions[conflict.key] ?? 'skip'} onChange={(action) => actions.setDecision(conflict.key, action)} label={conflict.name} />
                </ImportRow>
              ))}
            </div>
          </section>
        ) : null}
        {inspection.conflicts.length > 0 && inspection.connections.length > 0 ? <div className="border-t border-primary" /> : null}
        {inspection.connections.length > 0 ? (
          <section className="flex flex-col gap-4 px-4 py-4">
            <header className="flex items-start gap-3">
              <div className="flex flex-1 flex-col gap-0.5">
                <h3 className="text-label-md font-semibold text-primary">{connectingTitle(inspection.connections.length)}</h3>
                <p className="text-body-sm text-secondary">Connect them now or later. Each one warns where it’s used.</p>
              </div>
              <AskAssistantButton connections={inspection.connections} />
            </header>
            <div className="flex flex-col gap-3">
              {inspection.connections.map((connection) => (
                <ConnectionRow key={connection.key} connection={connection}>
                  <ReviewConnectionControl connection={connection} review={review} />
                </ConnectionRow>
              ))}
            </div>
          </section>
        ) : null}
        {error ? <p role="alert" className="px-4 pb-4 text-body-sm text-error">{error}</p> : null}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="ghost" onClick={actions.cancel} disabled={busy}>Cancel</Button>
        <Button variant="primary" onClick={() => void actions.confirm()} disabled={busy}>{busy ? 'Importing…' : 'Import'}</Button>
      </Modal.Footer>
    </Modal>
  );
}

function ReviewConnectionControl({ connection, review }: { connection: BundleImportConnection; review: ImportReview }) {
  const { actions } = useBundleImport();
  const chosen = review.choices[connection.key];
  if (connection.kind !== 'media') {
    return (
      <TargetPicker
        kind={connection.kind}
        label={chosen?.label}
        onPick={(target) => actions.setChoice(connection.key, { key: connection.key, targetId: target.id, label: target.name || 'Untitled' })}
      />
    );
  }
  async function chooseFile() {
    const filePath = await castApi.chooseImportReplacementMediaPath(connection.mediaType ?? 'image');
    if (filePath) actions.setChoice(connection.key, { key: connection.key, replacementPath: filePath, label: bundleFileName(filePath) });
  }
  return <Button size="sm" onClick={() => void chooseFile()}>{chosen?.label ?? 'Choose file…'}</Button>;
}
