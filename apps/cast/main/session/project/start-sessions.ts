import path from 'node:path';
import { dialog, type BrowserWindow } from 'electron';
import { SESSION_EVENTS, isSessionClient, type SessionProjectChange, type SessionState } from '@lumacast/protocol';
import type { IpcContext } from '../../ipc/context';
import type { MediaAdoption } from '../../media-adoption';
import { maskManagedMediaResult } from '../../media-capability';
import { createSessionService } from '../service';
import type { SessionService } from '../service-contract';
import type { ProjectRouter } from './project-router';
import { SessionProject, type SessionProjectOptions } from './session-project';
import type { WindowProjects } from './window-projects';

export interface SessionHostOptions {
  /** Opens a session copy in its own persistence process. */
  openDatabase: SessionProjectOptions['openDatabase'];
  /** Joining is refused while this machine is streaming or recording. */
  isBroadcasting(): boolean;
  /** This machine starts following another one: its own Stream has to let go of the global shortcuts. */
  onFollowHost(): void;
}

export interface StartSessionsOptions extends SessionHostOptions {
  userDataPath: string;
  router: ProjectRouter;
  windows: WindowProjects;
  adoption: MediaAdoption;
  context: Pick<IpcContext, 'mediaLibrary' | 'mediaDerivatives' | 'getMainWindow' | 'sanitizeSuggestedFileBaseName' | 'ensureFileExtension'>;
}

export interface Sessions {
  service: SessionService;
  /** Stops the network first, then puts the session copy away. */
  dispose(): Promise<void>;
}

/** Joins the project side to the network side, and both to the main window. */
export function startSessions({ userDataPath, router, windows, adoption, context, openDatabase, isBroadcasting, onFollowHost }: StartSessionsOptions): Sessions {
  const { mediaLibrary, mediaDerivatives, getMainWindow } = context;
  let sessionName = 'Session';
  let following = false;
  let shownPhase: SessionState['phase'] = 'off';

  function openWindow(): BrowserWindow | null {
    const window = getMainWindow();
    return window && !window.isDestroyed() ? window : null;
  }

  const project = new SessionProject({
    router, userDataPath, mediaLibrary, mediaDerivatives, adoption, openDatabase,
    network: {
      write: (operation, args) => service.write(operation, args),
      uploadMedia: (fileName, filePath) => service.uploadMedia(fileName, filePath),
      fetchMedia: (fileName, request) => service.fetchMedia(fileName, request),
    },
    sessionName: () => sessionName,
    isShown: () => shownPhase !== 'off',
    onCopyLost: (error) => {
      console.error('[Session] The project copy stopped working:', error);
      service.leave().catch((failure: unknown) => console.error('[Session] The session could not be left:', failure));
    },
    chooseBackupPath: async (suggestedName) => {
      const window = openWindow();
      const options: Electron.SaveDialogOptions = {
        title: 'Save Project Copy',
        defaultPath: `${context.sanitizeSuggestedFileBaseName(suggestedName, 'session')}.json`,
        filters: [{ name: 'Project Backup', extensions: ['json'] }],
        properties: ['createDirectory', 'showOverwriteConfirmation'],
      };
      const result = await (window ? dialog.showSaveDialog(window, options) : dialog.showSaveDialog(options));
      return result.canceled || !result.filePath ? null : path.resolve(context.ensureFileExtension(result.filePath, 'json'));
    },
  });

  const service: SessionService = createSessionService({
    userDataPath,
    project,
    isBroadcasting,
    onEvent: (event, payload) => {
      if (event === 'state') {
        const state = payload as SessionState;
        if (state.phase !== 'off') sessionName = state.sessionName;
        // Before the window hears of it, so the renderer cannot take the shortcuts again first.
        const follows = isSessionClient(state) || (state.phase === 'joining' && state.stage === 'copying');
        if (follows && !following) onFollowHost();
        following = follows;
        shownPhase = state.phase;
        if (state.phase === 'off') project.openLibrary();
      }
      const visible = event === 'project'
        ? maskManagedMediaResult(mediaDerivatives.attachToResult(project.localize(payload as SessionProjectChange)))
        : payload;
      const contents = openWindow()?.webContents;
      if (!contents) return;
      const changesProject = event === 'state'
        ? (payload as SessionState).phase === 'off'
        : event === 'project' && (payload as SessionProjectChange).kind === 'reset';
      const change = changesProject ? windows.announce(contents) : undefined;
      if (change === undefined) contents.send(SESSION_EVENTS[event], visible);
      else contents.send(SESSION_EVENTS[event], visible, change);
    },
  });

  return {
    service,
    dispose: async () => {
      // A session that is still starting waits for it.
      void adoption.stop();
      try {
        await service.dispose();
      } finally {
        await project.dispose();
      }
    },
  };
}
