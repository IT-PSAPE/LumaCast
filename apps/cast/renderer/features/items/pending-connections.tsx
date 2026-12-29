import { Button } from '@lumacast/ui';
import { useCast } from '../../contexts/app-context';
import { useProjectContent } from '../../contexts/use-project-content';
import { castApi } from '@renderer/runtime/cast-gateway';
import { castMediaSrc } from '../../utils/slides';
import { isConnectionMade, markConnectionMade, retargetCuePayload, type ImportedConnection } from './bundle-import';
import { AskAssistantButton, ConnectionRow, TargetPicker, connectingTitle } from './import-connections';
import { readableError, wasErrorShown } from '@renderer/runtime/readable-error';

/** The pending connections not made yet, read from the project as it is now. */
export function useOpenConnections(pending: readonly ImportedConnection[]): ImportedConnection[] {
  const project = useProjectContent();
  return pending.filter((connection) => !isConnectionMade(connection, project));
}

/**
 * What the last import left unconnected. A row goes away once its cues point
 * at something here, or its file is chosen, however that happened.
 */
export function PendingConnections({ open }: { open: readonly ImportedConnection[] }) {
  if (open.length === 0) return null;
  return (
    <section className="flex flex-col gap-4">
      <header className="flex items-start gap-3">
        <div className="flex flex-1 flex-col gap-0.5">
          <h3 className="text-label-md font-semibold text-primary">{connectingTitle(open.length)}</h3>
          <p className="text-body-sm text-secondary">Each one also shows a warning where it’s used.</p>
        </div>
        <AskAssistantButton connections={open} />
      </header>
      <div className="flex flex-col overflow-hidden rounded-container border border-primary">
        {open.map((connection) => (
          <div key={connection.key} className="border-b border-secondary px-3 py-2.5 last:border-b-0">
            <ConnectionRow connection={connection}>
              <ConnectControl connection={connection} />
            </ConnectionRow>
          </div>
        ))}
      </div>
    </section>
  );
}

function ConnectControl({ connection }: { connection: ImportedConnection }) {
  const { mutatePatch, setStatusText } = useCast();
  const { cues } = useProjectContent();

  async function connectTo(targetId: string) {
    try {
      for (const cueId of connection.cueIds) {
        const cue = cues.find((candidate) => candidate.id === cueId);
        if (cue) await mutatePatch(() => castApi.updateCue({ id: cue.id, payload: retargetCuePayload(cue, targetId) }));
      }
    } catch (error) {
      if (!wasErrorShown(error)) setStatusText(readableError(error));
    }
  }

  async function chooseFile() {
    if (!connection.mediaAssetId) return;
    const assetId = connection.mediaAssetId;
    try {
      const filePath = await castApi.chooseImportReplacementMediaPath(connection.mediaType ?? 'image');
      // The picked file travels as an import capability, as the Media library's relink does.
      if (!filePath) return;
      await mutatePatch(() => castApi.updateMediaAssetSrc(assetId, castMediaSrc(filePath)), { action: 'Connect file' });
      markConnectionMade(connection.key);
    } catch (error) {
      if (!wasErrorShown(error)) setStatusText(readableError(error));
    }
  }

  if (connection.kind === 'media') return <Button size="sm" onClick={() => void chooseFile()}>Choose file…</Button>;
  return <TargetPicker kind={connection.kind} onPick={(target) => void connectTo(target.id)} />;
}
