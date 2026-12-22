import { Button, Toaster, Tooltip, TooltipProvider } from '@lumacast/ui';
import { ArrowSquareOut, FilmSlate, GearSix, Broadcast } from '@phosphor-icons/react';
import {
  LiveIndicator, AppStatusBar, MonitorStage, SettingsDialogContainer, StreamStudioProvider, WorkbenchDocks,
  workbenchRowsTemplate, FileDropOverlay, useLiveFigures, useStreamApplicationMenu, useStreamShortcuts, useStreamStudio, useWorkbenchContext,
} from '@lumacast/stream-studio';
import { TitleBar } from './chrome/title-bar';

// Populated only if the build defines it (no current Vite config does); the
// About dialog falls back to the product name alone when it's absent.
const appVersion = import.meta.env.PACKAGE_VERSION as string | undefined;

/** LumaStream's whole-window shell: title bar, settings dialog, monitor stage, docks, drop overlay and status bar. */
export function App() {
  return (
    <TooltipProvider>
      <Toaster position="bottom-right" className="mb-chrome-status" max={1} />
      <StreamStudioProvider api={window.streamApi} appVersion={appVersion}>
        <Shell />
      </StreamStudioProvider>
    </TooltipProvider>
  );
}

function Shell() {
  const studio = useStreamStudio();
  // A whole-window app owns the native menu and the window's keyboard shortcuts.
  const appMenus = useStreamApplicationMenu();
  useStreamShortcuts();
  const { platform } = studio;
  const menuMode = platform === 'darwin' ? 'native' : 'hamburger';

  if (!studio.ready) return (
    <main className="app-shell app-shell--loading">
      <TitleBar platform={platform} menuMode={menuMode} title="LumaStream" menus={appMenus} />
      {studio.loadingError ? <section className="fatal" aria-labelledby="workspace-load-error">
        <div className="fatal-mark"><Broadcast className="size-icon-lg" /></div>
        <h1 id="workspace-load-error">Stream could not start</h1>
        <p role="alert">{studio.loadingError}</p>
        <Button onClick={studio.retryLoad}>Retry</Button>
      </section> : <section className="loading" aria-live="polite">
        <div className="brand-pulse"><Broadcast className="size-icon-lg" /></div><span>Starting Stream</span>
      </section>}
    </main>
  );
  return <StudioWindow />;
}

function StudioWindow() {
  const studio = useStreamStudio();
  const live = useLiveFigures();
  const { working, workbench, features, runtime } = useWorkbenchContext();
  const { scenes, multiview, recording, streaming } = features;
  const { project, activeScene } = runtime;
  const { settings, hotkeys } = studio;

  return (
    <main className="app-shell" {...studio.fileDrop.handlers}>
      <TitleBar platform={studio.platform} menuMode={studio.platform === 'darwin' ? 'native' : 'hamburger'} title="LumaStream" menus={studio.appMenus}>
        <LiveIndicator streamStatus={streaming.streamStatus} streamDuration={live.streamDuration} reconnectCount={streaming.reconnectCount}
          recording={recording.recordingFinalizing ? 'finalizing' : recording.recordingStartedAt === null ? 'off' : recording.recordingPausedAt === null ? 'recording' : 'paused'}
          recordingDuration={live.recordingDuration} />
        <Button variant="ghost" size="md" pressed={project.studioMode} disabled={scenes.transition !== null} onClick={scenes.toggleStudioMode}><FilmSlate className="size-icon-md" />Studio Mode</Button>
        <Tooltip content="Open program projector"><Button.Icon variant="ghost" size="md" label="Open program projector" onClick={() => multiview.openProjector('program')}><ArrowSquareOut /></Button.Icon></Tooltip>
        <Tooltip content="Settings"><Button.Icon variant="ghost" size="md" label="Open settings" onClick={(event) => studio.openSettings(event.currentTarget)}><GearSix /></Button.Icon></Tooltip>
      </TitleBar>

      {settings.open && <SettingsDialogContainer
        openerRef={settings.openerRef}
        onClose={settings.close}
        hotkeys={hotkeys}
        videoEncoderOptions={settings.videoEncoderOptions}
        systemVideoEncoder={settings.systemVideoEncoder}
        monitorDeviceSelectionSupported={settings.monitorDeviceSelectionSupported}
      />}

      <section
        ref={workbench.workbenchRef}
        className={`workbench${workbench.workbenchResizing ? ` resizing-${workbench.workbenchResizing}` : ''}${workbench.dockDrag ? ' reordering' : ''}`}
        style={{ gridTemplateRows: workbenchRowsTemplate(workbench.workbenchLayout.bottomPanelHeight, workbench.visibleDockIds.length) ?? undefined }}
        onPointerDown={workbench.handleWorkbenchTitlePointerDown}
        onPointerMove={workbench.handleWorkbenchTitlePointerMove}
        onPointerUp={workbench.endDockDrag}
        onPointerCancel={workbench.endDockDrag}
      >
        <MonitorStage />
        <WorkbenchDocks />
      </section>
      {studio.fileDrop.isDragActive && <FileDropOverlay sceneName={activeScene.name} />}

      <AppStatusBar output={project.output} working={working} streamStatus={streaming.streamStatus} streamDuration={live.streamDuration}
        reconnectCount={streaming.reconnectCount} runtimeStats={live.runtimeStats} figures={live.figures} streamHealth={streaming.streamHealth}
        recording={{ startedAt: recording.recordingStartedAt, pausedAt: recording.recordingPausedAt, finalizing: recording.recordingFinalizing, duration: live.recordingDuration }} />
    </main>
  );
}
