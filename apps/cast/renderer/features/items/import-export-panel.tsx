import { useMemo } from 'react';
import { Banner, Button, EmptyState, Field, Switch } from '@lumacast/ui';
import { pickEverything, useBundleExport, useExportGroups } from './bundle-export';
import { useBundleImport } from './bundle-import';
import { ExportPicker } from './export-picker';
import { PendingConnections, useOpenConnections } from './pending-connections';

/** Settings › Import & Export: export inline, import by dropping or choosing a file. */
export function ImportExportPanel() {
  return (
    <div className="flex flex-col gap-10">
      <ExportSection />
      <ImportSection />
    </div>
  );
}

function ExportSection() {
  const groups = useExportGroups();
  // Everything ticked, every row closed; what's ticked follows the project until changed.
  const defaultPicks = useMemo(() => pickEverything(groups), [groups]);
  const exporter = useBundleExport(groups, defaultPicks);
  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-col gap-1">
        <h2 className="text-label-md font-semibold text-primary">Export</h2>
        <p className="text-body-sm text-secondary">Playlists, devices and settings stay on this computer.</p>
      </header>
      {groups.length > 0 ? (
        <ExportPicker
          groups={groups}
          picks={exporter.picks}
          onToggleItem={exporter.toggleItem}
          onSetKind={exporter.setKind}
          placement="page"
        />
      ) : (
        <EmptyState.Root variant="dropzone">
          <EmptyState.Description>Nothing to export yet.</EmptyState.Description>
        </EmptyState.Root>
      )}
      {exporter.error ? (
        <Banner tone="error">
          {exporter.error}
          <Banner.Dismiss onClick={exporter.clearError} />
        </Banner>
      ) : null}
      <div className="flex items-center gap-3">
        <Field labelPlacement="inline" className="gap-3">
          <Switch checked={exporter.includeMedia} onCheckedChange={exporter.setIncludeMedia} />
          <Field.Label>Include media files</Field.Label>
        </Field>
        <span className="ml-auto text-body-sm text-secondary" aria-live="polite">{exporter.summary}</span>
        <Button variant="primary" onClick={() => void exporter.exportToFile('LumaCast export')} disabled={exporter.count === 0 || exporter.exporting}>
          {exporter.exporting ? 'Exporting…' : 'Export…'}
        </Button>
      </div>
    </section>
  );
}

function ImportSection() {
  const { state: { lastImport, busy, error, review }, actions } = useBundleImport();
  const open = useOpenConnections(lastImport?.pending ?? []);
  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-label-md font-semibold text-primary">Import</h2>
      {error && !review ? (
        <Banner tone="error">
          {error}
          <Banner.Dismiss onClick={actions.clearError} />
        </Banner>
      ) : null}
      {lastImport ? (
        <Banner tone="success">
          {lastImport.fileName} was added.
          <Banner.Dismiss onClick={actions.dismissLastImport} />
        </Banner>
      ) : null}
      {/* While things wait to be connected, the list takes the drop zone's place. A file dropped anywhere still imports. */}
      {open.length > 0 ? <PendingConnections open={open} /> : (
        <EmptyState.Root variant="dropzone">
          <EmptyState.Title>Drop a LumaCast file here</EmptyState.Title>
          <EmptyState.Action>
            <Button onClick={() => void actions.chooseAndImport()} disabled={busy}>{busy ? 'Importing…' : 'Choose file…'}</Button>
          </EmptyState.Action>
        </EmptyState.Root>
      )}
    </section>
  );
}
