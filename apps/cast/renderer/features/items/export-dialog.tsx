import { useMemo, useSyncExternalStore } from 'react';
import type { ItemRef } from '@lumacast/composition';
import { Button, Field, Modal, Switch } from '@lumacast/ui';
import { useProjectContent } from '../../contexts/use-project-content';
import { pickEverything, pickItems, useBundleExport, useExportGroups, type ExportKind, type ExportPicks } from './bundle-export';
import { ExportPicker } from './export-picker';

type ExportTarget = { kind: 'items'; itemRefs: readonly ItemRef[] } | { kind: 'workspace' };
let openFor: ExportTarget | null = null;
const listeners = new Set<() => void>();
function setOpenFor(next: ExportTarget | null) {
  openFor = next;
  for (const listener of listeners) listener();
}

/** Opens Export with these items ticked, plus their themes. */
export function openExportDialog(itemRefs: readonly ItemRef[]) {
  if (itemRefs.length > 0) setOpenFor({ kind: 'items', itemRefs });
}

/** Opens Export with all exportable workspace content ticked. */
export function openWorkspaceExportDialog() {
  setOpenFor({ kind: 'workspace' });
}

/** Mounted once in the app shell. */
/** Closes the Export dialog, if it is open. */
export function closeExportDialog() {
  setOpenFor(null);
}

export function ExportDialogHost() {
  const target = useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => openFor,
  );
  if (!target) return null;
  const key = target.kind === 'workspace' ? 'workspace' : target.itemRefs.map((ref) => `${ref.type}:${ref.id}`).join(',');
  return <ExportDialog key={key} target={target} onClose={() => setOpenFor(null)} />;
}

function ExportDialog({ target, onClose }: { target: ExportTarget; onClose: () => void }) {
  const itemRefs = target.kind === 'items' ? target.itemRefs : [];
  const { presentationsById, lyricsById } = useProjectContent();
  const groups = useExportGroups();
  const defaultPicks: ExportPicks = useMemo(() => target.kind === 'workspace' ? pickEverything(groups) : pickItems(target.itemRefs, (ref) =>
    (ref.type === 'presentation' ? presentationsById.get(ref.id)?.themeId : lyricsById.get(ref.id)?.themeId) ?? null), [groups, lyricsById, presentationsById, target]);
  const exporter = useBundleExport(groups, defaultPicks);
  const titles = itemRefs
    .map((ref) => (ref.type === 'presentation' ? presentationsById.get(ref.id)?.title : lyricsById.get(ref.id)?.title))
    .filter((title): title is string => Boolean(title));
  const suggestedName = titles.length === 1 ? titles[0] : 'LumaCast export';

  async function handleExport() {
    if (await exporter.exportToFile(suggestedName)) onClose();
  }

  return (
    <Modal open onClose={onClose} closeDisabled={exporter.exporting} size="md">
      <Modal.Header><Modal.Title>Export</Modal.Title></Modal.Header>
      <Modal.Body className="overflow-y-auto">
        <ExportPicker
          groups={groups}
          picks={exporter.picks}
          onToggleItem={exporter.toggleItem}
          onSetKind={exporter.setKind}
          placement="dialog"
          defaultOpen={Array.from(new Set<ExportKind>(itemRefs.map((ref) => ref.type)))}
        />
        <Field labelPlacement="inline" className="gap-3 px-4 py-3">
          <Switch checked={exporter.includeMedia} onCheckedChange={exporter.setIncludeMedia} />
          <Field.Label>Include media files</Field.Label>
        </Field>
        {exporter.error ? <p role="alert" className="px-4 pb-4 text-body-sm text-error">{exporter.error}</p> : null}
      </Modal.Body>
      <Modal.Footer>
        <span className="mr-auto text-body-sm text-secondary" aria-live="polite">{exporter.summary}</span>
        <Button variant="ghost" onClick={onClose} disabled={exporter.exporting}>Cancel</Button>
        <Button variant="primary" onClick={() => void handleExport()} disabled={exporter.count === 0 || exporter.exporting}>
          {exporter.exporting ? 'Exporting…' : 'Export…'}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
