import { useCallback, useEffect } from 'react';
import { useCast } from '../contexts/app-context';
import { useAppMenu } from '../application/use-app-menu';
import { useAgentChatActions } from '../features/agent';
import { AskAssistantProvider } from '../contexts/ask-assistant-context';
import { OutputToggles } from '../features/outputs';
import { SessionPopover } from '../features/session';
import { AppToolbar } from '../features/workbench';
import { useOpenProject } from '../contexts/use-project-switch';
import { StageMessageBar } from '../features/playback';
import { StatusBar } from './status-bar';
import { WorkbenchScreenRouter } from '../workbench-screen-router';
import { OutputShortcuts } from '../application/output-shortcuts';
import { StreamHost } from '../application/stream';
import { BundleTransferHost } from '../features/items';
import { loadPartsAhead } from '../utils/lazy-ahead';
import { Button } from '@lumacast/ui';

export function AppLayoutContent() {
  const { snapshot, isLoadingSnapshot, snapshotLoadError, retrySnapshotLoad } = useCast();
  const project = useOpenProject();
  // The first screen is up, so there is time to get the next ones ready.
  const opened = snapshot !== null;
  useEffect(() => (opened ? loadPartsAhead() : undefined), [opened]);
  const assistant = useAgentChatActions();
  const askAssistant = useCallback((prompt: string) => {
    assistant.setDraft(prompt);
    assistant.open();
  }, [assistant]);

  return (
    <div className="relative flex h-screen flex-col">
      <AppToolbar message={<StageMessageBar />} outputs={<OutputToggles />} session={<SessionPopover />} />
      <main className="min-h-0 flex-1">
        {snapshot ? (
          <AskAssistantProvider value={askAssistant}>
            {/* A name or dialog left open belongs to the project it was opened on. */}
            <WorkbenchScreenRouter key={project} />
            {/* A sibling, not a wrapper: mounting Stream never remounts LumaCast. */}
            <OutputShortcuts />
            <StreamHost />
            <BundleTransferHost />
          </AskAssistantProvider>
        ) : snapshotLoadError && !isLoadingSnapshot ? (
          <div className="flex h-full items-center justify-center p-6">
            <div className="flex max-w-xl flex-col gap-3 rounded-container border border-secondary bg-secondary p-5 text-left">
              <div className="text-label-md font-semibold text-primary">LumaCast could not load its project data.</div>
              <div className="text-body-sm text-secondary">
                {snapshotLoadError}
              </div>
              <div className="text-body-sm text-tertiary">
                This often points to a corrupted or incompatible local database on this machine.
              </div>
              <div>
                <Button
                  variant="primary"
                  onClick={() => { void retrySnapshotLoad(); }}
                  className="text-body-sm"
                >
                  Retry startup
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex h-full items-center justify-center text-secondary">
            Loading LumaCast App
          </div>
        )}
      </main>
      <StatusBar />
      <AppMenu />
    </div>
  );
}

/** Follows the live slide and the selection, so it is a part of its own: the whole window must not render again with it. */
function AppMenu() {
  useAppMenu();
  return null;
}
