import { useEffect } from 'react';
import { AppProvider } from './contexts/app-context';
import { AssetEditorProvider } from './contexts/asset-editor/asset-editor-context';
import { CanvasProvider } from './contexts/canvas/canvas-context';
import { NavigationProvider } from './contexts/navigation-context';
import { PlaybackProvider } from './contexts/playback/playback-context';
import { PlaybackSchedulesProvider } from './contexts/playback-schedules-context';
import { SlideProvider } from './contexts/slide-context';
import { TimersProvider } from './contexts/timers/timers-context';
import { WorkbenchProvider } from './contexts/workbench-context';
import { AgentActionDispatcher } from './application/agent/agent-action-dispatcher';
import { AgentChatProvider } from './features/agent';
import { DeferredAppOverlays } from './application/deferred-app-overlays';
import { CrashRecoveryBridge } from './application/crash-recovery';
import { LoadingScreenBridge } from './application/loading-screen-bridge';
import { SessionBridge } from './application/session/session-bridge';
import { CommandPaletteProvider } from './contexts/command-palette-context';
import { CreateItemProvider } from './features/items';
import { LyricEditorProvider } from './features/items';
import { AutomationProvider, AutomationTriggers } from './features/automation';
import { LiveViewHost, MediaResidencyBoundary, NdiOutputsGate, OutputChannelsGate, PlaybackEventRecorder, ProgramVideoBoundary, VideoFaultNotices } from './features/playback';
import { SlideRenderHost } from './rendering/slide-render-host';
import { useObservabilityRuntime } from './features/observability';
import { recordObsEvent } from './features/observability';
import { ObservabilityPortProvider, type ObservabilityPort } from './contexts/observability-port';
import { ErrorBoundary } from './components/feedback/error-boundary';
import { SplitPanel } from '@renderer/components/layout/panel-split/split-panel';
import { AppLayoutContent } from './shell/app-layout-content';
import { ConfirmProvider } from '@lumacast/ui';
import { CastGatewayToasts } from './application/gateway-toasts';

const observabilityPort: ObservabilityPort = { record: recordObsEvent };

function ObservabilityRuntime() {
  useObservabilityRuntime();
  return null;
}

// Navigation safety only: dropping a file outside a scoped drop zone (media
// bins, upload dialogs) must not navigate the window to the file. This guard
// claims nothing, shows no overlay, and imports nothing: a dropped .cst is
// imported by BundleTransferHost, which listens on the window too.
export function FileDropNavigationGuard() {
  useEffect(() => {
    function handleDragOver(event: DragEvent) {
      if (Array.from(event.dataTransfer?.types ?? []).includes('Files')) event.preventDefault();
    }

    function handleDrop(event: DragEvent) {
      if (Array.from(event.dataTransfer?.types ?? []).includes('Files')) event.preventDefault();
    }

    window.addEventListener('dragover', handleDragOver);
    window.addEventListener('drop', handleDrop);
    return () => {
      window.removeEventListener('dragover', handleDragOver);
      window.removeEventListener('drop', handleDrop);
    };
  }, []);

  return null;
}

export function App() {
  return (
    <ErrorBoundary>
      <WorkbenchProvider>
        <ObservabilityRuntime />
        <ConfirmProvider>
          <AgentChatProvider>
            <ObservabilityPortProvider port={observabilityPort}>
              <AppProvider>
                <TimersProvider>
                  <AssetEditorProvider>
                    <NavigationProvider>
                      <PlaybackProvider>
                        <SlideProvider>
                          <PlaybackSchedulesProvider>
                            <MediaResidencyBoundary>
                              <AutomationProvider observability={observabilityPort}>
                                <LyricEditorProvider>
                                  <CreateItemProvider>
                                    <CanvasProvider>
                                      <CommandPaletteProvider>
                                        <NdiOutputsGate />
                                        <AutomationTriggers />
                                        <LoadingScreenBridge />
                                        <SessionBridge />
                                        <CrashRecoveryBridge />
                                        <SplitPanel>
                                          <ProgramVideoBoundary>
                                            <AppLayoutContent />
                                            <OutputChannelsGate />
                                            <VideoFaultNotices />
                                            <PlaybackEventRecorder />
                                          </ProgramVideoBoundary>
                                          {/* Inside SplitPanel so workbench.togglePanel can reach the
                                              panel-route context; every other provider it needs is above. */}
                                          <AgentActionDispatcher />
                                        </SplitPanel>
                                        <DeferredAppOverlays />
                                        <FileDropNavigationGuard />
                                        <SlideRenderHost />
                                        <LiveViewHost />
                                        <CastGatewayToasts />
                                      </CommandPaletteProvider>
                                    </CanvasProvider>
                                  </CreateItemProvider>
                                </LyricEditorProvider>
                              </AutomationProvider>
                            </MediaResidencyBoundary>
                          </PlaybackSchedulesProvider>
                        </SlideProvider>
                      </PlaybackProvider>
                    </NavigationProvider>
                  </AssetEditorProvider>
                </TimersProvider>
              </AppProvider>
            </ObservabilityPortProvider>
          </AgentChatProvider>
        </ConfirmProvider>
      </WorkbenchProvider>
    </ErrorBoundary>
  );
}
