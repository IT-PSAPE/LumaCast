import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { applySceneEditorState, describeSceneEdit, sceneEditorState, sceneHistoryBlockReason, sceneHistoryChange, SceneHistory, type SceneHistoryOptions } from '../../shared/scene-history';
import { flattenSourceNodes } from '@lumacast/stream-model';
import type {
  SceneCollectionSummary, StreamAPI, StreamProfileSummary, StreamProject, StreamSource, StreamWorkspace,
} from '@lumacast/stream-model';
import { friendlyError } from '../../shared/friendly-error';
import { WorkspaceAutosave } from './workspace-autosave';

export type WorkspaceDialogKind = 'new' | 'duplicate' | 'rename' | 'delete';

export interface UseWorkspaceParams {
  api: StreamAPI;
  setActionError: (message: string) => void;
  working: boolean;
  setWorking: (working: boolean) => void;
  /** Read the committed on-air graph when checking history. */
  getProgramProject?: () => StreamProject | null;
  /** True while recording, streaming, or the replay buffer is active — gates profile/collection switches. */
  isOutputActive: () => boolean;
  /** Commit staged controls while project edits are still accepted, before the final save. */
  flushSettings?: () => Promise<void>;
  /** Called only after a successful save, while the renderer can still send its final chunks. */
  drainRecordings?: () => Promise<void>;
  /** Tears down runtime/selection/dialog state owned by other features ahead of a scene-collection switch. */
  onWorkspaceChanging: () => void;
}

export interface UseWorkspaceResult {
  isClosing: () => boolean;
  project: StreamProject | null;
  setProjectValue: (update: (current: StreamProject) => StreamProject, history?: SceneHistoryOptions) => void;
  allSources: StreamSource[];
  allSourcesRef: RefObject<StreamSource[]>;
  projectRef: RefObject<StreamProject | null>;
  loadingError: string;
  retryLoad: () => void;

  activeCollectionId: string | null;
  collections: SceneCollectionSummary[];
  activeCollection: SceneCollectionSummary | null;
  activeProfileId: string | null;
  profiles: StreamProfileSummary[];
  activeProfile: StreamProfileSummary | null;

  collectionDialog: WorkspaceDialogKind | null;
  setCollectionDialog: Dispatch<SetStateAction<WorkspaceDialogKind | null>>;
  profileDialog: WorkspaceDialogKind | null;
  setProfileDialog: Dispatch<SetStateAction<WorkspaceDialogKind | null>>;
  collectionNameDraft: string;
  setCollectionNameDraft: Dispatch<SetStateAction<string>>;
  profileNameDraft: string;
  setProfileNameDraft: Dispatch<SetStateAction<string>>;
  collectionError: string;
  profileError: string;

  openCollectionDialog: (kind: WorkspaceDialogKind) => void;
  openProfileDialog: (kind: WorkspaceDialogKind) => void;
  submitCollectionDialog: () => Promise<void>;
  submitProfileDialog: () => Promise<void>;
  activateCollection: (id: string) => Promise<void>;
  activateProfile: (id: string) => Promise<void>;
  importProfileFromFile: () => Promise<void>;
  importCollectionFromFile: () => Promise<void>;
  exportActiveCollection: () => Promise<void>;
  exportActiveProfile: () => Promise<void>;

  undoAvailable: boolean;
  redoAvailable: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  undoSceneEdit: () => void;
  redoSceneEdit: () => void;
}

/**
 * Project persistence (debounced save, initial load), scene collection and
 * profile state/dialogs/CRUD/import/export, and scene undo/redo history.
 */
export function useWorkspace(params: UseWorkspaceParams): UseWorkspaceResult {
  const { api, setActionError, working, setWorking, isOutputActive, onWorkspaceChanging } = params;

  const [project, setProject] = useState<StreamProject | null>(null);
  const [activeCollectionId, setActiveCollectionId] = useState<string | null>(null);
  const [collections, setCollections] = useState<SceneCollectionSummary[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<StreamProfileSummary[]>([]);
  const [collectionDialog, setCollectionDialog] = useState<WorkspaceDialogKind | null>(null);
  const [profileDialog, setProfileDialog] = useState<WorkspaceDialogKind | null>(null);
  const [collectionNameDraft, setCollectionNameDraft] = useState('');
  const [profileNameDraft, setProfileNameDraft] = useState('');
  const [collectionError, setCollectionError] = useState('');
  const [profileError, setProfileError] = useState('');
  const [loadingError, setLoadingError] = useState('');
  const [historyLabels, setHistoryLabels] = useState<{ undo: string | null; redo: string | null }>({ undo: null, redo: null });
  const historiesRef = useRef(new Map<string, SceneHistory>());
  const updateHistoryLabels = useCallback((collectionId: string | null) => {
    const history = collectionId ? historiesRef.current.get(collectionId) : undefined;
    setHistoryLabels({ undo: history?.undoLabel ?? null, redo: history?.redoLabel ?? null });
  }, []);

  const allSources = useMemo(() => project?.scenes.flatMap((scene) => flattenSourceNodes(scene.sources)) ?? [], [project]);
  const allSourcesRef = useRef<StreamSource[]>([]);
  allSourcesRef.current = allSources;
  const projectRef = useRef<StreamProject | null>(null);
  const ownerRef = useRef<{ collectionId: string; profileId: string; project: StreamProject } | null>(null);
  const sessionRef = useRef(0);
  const loadRequestRef = useRef(0);
  const mountedRef = useRef(false);
  const workspaceChangingRef = useRef(false);
  const workspaceClosingRef = useRef(false);
  const closeRequestRef = useRef(0);
  const isClosing = useCallback(() => workspaceClosingRef.current, []);
  // Recorder and settings hooks use this workspace themselves. Keep their latest
  // callbacks without detaching the IPC listener on every render.
  const shutdown = useRef(params);
  useLayoutEffect(() => { shutdown.current = params; });
  const autosave = useMemo(() => new WorkspaceAutosave(api), [api]);
  const activeAutosaveRef = useRef(autosave);

  const replaceWorkspace = useCallback((workspace: StreamWorkspace) => {
    ownerRef.current = { collectionId: workspace.activeCollectionId, profileId: workspace.activeProfileId, project: workspace.project };
    projectRef.current = workspace.project;
    setActiveCollectionId(workspace.activeCollectionId);
    setCollections(workspace.collections);
    setActiveProfileId(workspace.activeProfileId);
    setProfiles(workspace.profiles);
    setProject(workspace.project);
    updateHistoryLabels(workspace.activeCollectionId);
  }, [updateHistoryLabels]);

  const retryLoad = useCallback(() => {
    if (ownerRef.current) return;
    const session = sessionRef.current;
    const request = ++loadRequestRef.current;
    setLoadingError('');
    void api.loadProject().then((workspace) => {
      if (!mountedRef.current || session !== sessionRef.current || request !== loadRequestRef.current) return;
      replaceWorkspace(workspace);
    }).catch((error) => {
      if (mountedRef.current && session === sessionRef.current && request === loadRequestRef.current) setLoadingError(friendlyError(error));
    });
  }, [api, replaceWorkspace]);

  const activeCollection = collections.find((collection) => collection.id === activeCollectionId) ?? null;
  const activeProfile = profiles.find((profile) => profile.id === activeProfileId) ?? null;

  useEffect(() => {
    mountedRef.current = true;
    activeAutosaveRef.current = autosave;
    ++sessionRef.current;
    workspaceChangingRef.current = false;
    workspaceClosingRef.current = false;
    ownerRef.current = null;
    projectRef.current = null;
    setProject(null);
    setActiveCollectionId(null);
    setActiveProfileId(null);
    historiesRef.current.clear();
    updateHistoryLabels(null);
    retryLoad();
    // Cleanup bumps the live counters (not values captured at setup), so it goes through the ref objects.
    const loadRequest = loadRequestRef;
    const closeRequest = closeRequestRef;
    return () => {
      mountedRef.current = false;
      ++loadRequest.current;
      ++closeRequest.current;
      // Native close/quit awaits the explicit flush below. Ordinary React
      // teardown still submits the last revision to its original API session.
      autosave.onError = null;
      void autosave.flush().catch(() => undefined);
    };
  }, [autosave, retryLoad, updateHistoryLabels]);

  useEffect(() => {
    const reportError = (error: unknown) => setActionError(`Could not save project settings: ${friendlyError(error)}`);
    autosave.onError = reportError;
    // Electron's main process owns graceful destruction. It either approves
    // native close/quit or reissues a reload after the same persistence gate.
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    if (typeof api.onProjectFlush === 'function') window.addEventListener('beforeunload', beforeUnload);
    const unsubscribe = api.onProjectFlush?.(async (closing) => {
      const request = ++closeRequestRef.current;
      if (!closing) { workspaceClosingRef.current = false; return; }
      let draining = false;
      try {
        // Visible draft commits are synchronous. Freeze subsequent edits while
        // waiting for any settings writes, including service credentials.
        const settings = shutdown.current.flushSettings?.();
        workspaceClosingRef.current = true;
        if (settings) await settings;
        if (request !== closeRequestRef.current) return;
        await autosave.flush();
        if (request !== closeRequestRef.current) return;
        draining = true;
        await shutdown.current.drainRecordings?.();
      } catch (error) {
        if (request === closeRequestRef.current) {
          workspaceClosingRef.current = false;
          if (draining) setActionError(`Could not finish recording: ${friendlyError(error)}`);
          else reportError(error);
        }
        throw error;
      }
    });
    return () => {
      autosave.onError = null;
      unsubscribe?.();
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, [api, autosave, setActionError]);

  const setProjectValue = useCallback((update: (current: StreamProject) => StreamProject, options?: SceneHistoryOptions) => {
    const owner = ownerRef.current;
    if (!mountedRef.current || activeAutosaveRef.current !== autosave || !owner || workspaceChangingRef.current || workspaceClosingRef.current) return;
    const next = update(owner.project);
    if (next === owner.project) return;
    const previousState = sceneEditorState(owner.project);
    const nextState = sceneEditorState(next);
    if (sceneHistoryChange(previousState, nextState)) {
      let history = historiesRef.current.get(owner.collectionId);
      if (!history) {
        history = new SceneHistory();
        historiesRef.current.set(owner.collectionId, history);
      }
      history.record(previousState, options?.historyLabel ?? describeSceneEdit(previousState, nextState), options?.historyGroup, options?.historyReverted);
      updateHistoryLabels(owner.collectionId);
    }
    ownerRef.current = { ...owner, project: next };
    projectRef.current = next;
    autosave.schedule(ownerRef.current);
    setProject(next);
  }, [autosave, updateHistoryLabels]);

  const moveHistory = (direction: 'undo' | 'redo') => {
    const owner = ownerRef.current;
    if (!owner || workspaceChangingRef.current || workspaceClosingRef.current) return;
    const history = historiesRef.current.get(owner.collectionId);
    const state = direction === 'undo' ? history?.peekUndo() : history?.peekRedo();
    if (!history || !state) return;
    const next = applySceneEditorState(owner.project, state);
    const program = shutdown.current.getProgramProject?.() ?? null;
    const reason = sceneHistoryBlockReason(owner.project, next, program);
    if (reason) { setActionError(reason); return; }
    if (direction === 'undo') history.undo(sceneEditorState(owner.project));
    else history.redo(sceneEditorState(owner.project));
    // History navigation bypasses recording while retaining the normal save path.
    ownerRef.current = { ...owner, project: next };
    projectRef.current = next;
    autosave.schedule(ownerRef.current);
    setProject(next);
    setActionError('');
    updateHistoryLabels(owner.collectionId);
  };

  const undoSceneEdit = () => moveHistory('undo');
  const redoSceneEdit = () => moveHistory('redo');

  const applyWorkspace = (workspace: StreamWorkspace) => {
    if (workspace.activeCollectionId !== activeCollectionId) {
      onWorkspaceChanging();
    }
    replaceWorkspace(workspace);
  };

  const changeWorkspace = async (operation: () => Promise<StreamWorkspace | null>, onError: (message: string) => void = setCollectionError): Promise<boolean> => {
    if (activeAutosaveRef.current !== autosave || !project || !activeCollectionId || !activeProfileId) return false;
    if (workspaceChangingRef.current || workspaceClosingRef.current) return false;
    if (working || isOutputActive()) {
      const message = 'Stop recording, streaming, and replay buffer before changing profiles or collections.';
      setActionError(message);
      onError(message);
      return false;
    }
    const session = sessionRef.current;
    const isCurrent = () => mountedRef.current && session === sessionRef.current;
    workspaceChangingRef.current = true;
    setWorking(true);
    setActionError('');
    try {
      await autosave.flush();
      if (!isCurrent() || workspaceClosingRef.current) return false;
      const workspace = await operation();
      if (!isCurrent() || !workspace) return false;
      applyWorkspace(workspace);
      return true;
    } catch (error) {
      if (isCurrent()) {
        const message = friendlyError(error);
        setActionError(`Workspace could not be changed: ${message}`);
        onError(message);
      }
      return false;
    } finally {
      if (isCurrent()) { workspaceChangingRef.current = false; setWorking(false); }
    }
  };

  const activateCollection = async (id: string) => {
    if (id === activeCollectionId) return;
    await changeWorkspace(() => api.activateCollection(id));
  };

  const activateProfile = async (id: string) => {
    if (id === activeProfileId) return;
    await changeWorkspace(() => api.activateProfile(id), setProfileError);
  };

  const submitCollectionDialog = async () => {
    if (!collectionDialog || !activeCollectionId || working) return;
    if (collectionDialog === 'rename') {
      const session = sessionRef.current;
      const isCurrent = () => mountedRef.current && session === sessionRef.current;
      setWorking(true);
      setActionError('');
      try {
        const next = await api.renameCollection(activeCollectionId, collectionNameDraft);
        if (!isCurrent()) return;
        setCollections(next);
        setCollectionDialog(null);
      } catch (error) {
        const message = friendlyError(error);
        if (isCurrent()) {
          setActionError(`Scene collection could not be renamed: ${message}`);
          setCollectionError(message);
        }
      } finally { if (isCurrent()) setWorking(false); }
      return;
    }
    if (collectionDialog === 'delete') {
      const changed = await changeWorkspace(() => api.deleteCollection(activeCollectionId));
      if (changed) setCollectionDialog(null);
      return;
    }
    const name = collectionNameDraft.trim();
    if (!name) return;
    const duplicateCurrent = collectionDialog === 'duplicate';
    const changed = await changeWorkspace(() => api.createCollection(name, duplicateCurrent));
    if (changed) setCollectionDialog(null);
  };

  const submitProfileDialog = async () => {
    if (!profileDialog || !activeProfileId || working) return;
    if (profileDialog === 'rename') {
      const session = sessionRef.current;
      const isCurrent = () => mountedRef.current && session === sessionRef.current;
      setWorking(true);
      setActionError('');
      try {
        const next = await api.renameProfile(activeProfileId, profileNameDraft);
        if (!isCurrent()) return;
        setProfiles(next);
        setProfileDialog(null);
      } catch (error) {
        const message = friendlyError(error);
        if (isCurrent()) {
          setActionError(`Profile could not be renamed: ${message}`);
          setProfileError(message);
        }
      } finally { if (isCurrent()) setWorking(false); }
      return;
    }
    if (profileDialog === 'delete') {
      const changed = await changeWorkspace(() => api.deleteProfile(activeProfileId), setProfileError);
      if (changed) setProfileDialog(null);
      return;
    }
    const name = profileNameDraft.trim();
    if (!name) return;
    const duplicateCurrent = profileDialog === 'duplicate';
    const changed = await changeWorkspace(() => api.createProfile(name, duplicateCurrent), setProfileError);
    if (changed) setProfileDialog(null);
  };

  const importProfileFromFile = async () => {
    setProfileError('');
    const changed = await changeWorkspace(() => api.importProfile(), setProfileError);
    if (changed) setProfileError('');
  };

  const importCollectionFromFile = async () => {
    setCollectionError('');
    const changed = await changeWorkspace(() => api.importCollection());
    if (changed) setCollectionError('');
  };

  const exportActiveCollection = async () => {
    if (!project || !activeCollectionId || !activeProfileId || working) return;
    const session = sessionRef.current;
    const isCurrent = () => mountedRef.current && session === sessionRef.current;
    setWorking(true);
    setActionError('');
    try {
      await autosave.flush();
      if (!isCurrent()) return;
      await api.exportCollection(activeCollectionId);
    } catch (error) {
      if (isCurrent()) setActionError(`Scene collection could not be exported: ${friendlyError(error)}`);
    } finally { if (isCurrent()) setWorking(false); }
  };

  const exportActiveProfile = async () => {
    if (!project || !activeCollectionId || !activeProfileId || working) return;
    const session = sessionRef.current;
    const isCurrent = () => mountedRef.current && session === sessionRef.current;
    setWorking(true);
    setActionError('');
    try {
      await autosave.flush();
      if (!isCurrent()) return;
      await api.exportProfile(activeProfileId);
    } catch (error) {
      if (isCurrent()) setActionError(`Profile could not be exported: ${friendlyError(error)}`);
    } finally { if (isCurrent()) setWorking(false); }
  };

  const openCollectionDialog = (kind: WorkspaceDialogKind) => {
    const currentName = activeCollection?.name ?? 'Scene Collection';
    setCollectionNameDraft(kind === 'rename' ? currentName : kind === 'duplicate' ? `${currentName} Copy`.slice(0, 80) : 'Scene Collection');
    setCollectionError('');
    setCollectionDialog(kind);
  };

  const openProfileDialog = (kind: WorkspaceDialogKind) => {
    const currentName = activeProfile?.name ?? 'Profile 1';
    setProfileNameDraft(kind === 'rename' ? currentName : kind === 'duplicate' ? `${currentName} Copy`.slice(0, 80) : 'Profile');
    setProfileError('');
    setProfileDialog(kind);
  };

  return {
    isClosing, project, setProjectValue, allSources, allSourcesRef, projectRef, loadingError, retryLoad,
    activeCollectionId, collections, activeCollection, activeProfileId, profiles, activeProfile,
    collectionDialog, setCollectionDialog, profileDialog, setProfileDialog,
    collectionNameDraft, setCollectionNameDraft, profileNameDraft, setProfileNameDraft,
    collectionError, profileError,
    openCollectionDialog, openProfileDialog, submitCollectionDialog, submitProfileDialog,
    activateCollection, activateProfile, importProfileFromFile, importCollectionFromFile,
    exportActiveCollection, exportActiveProfile,
    undoAvailable: historyLabels.undo !== null, redoAvailable: historyLabels.redo !== null,
    undoLabel: historyLabels.undo ? `Undo ${historyLabels.undo}` : null,
    redoLabel: historyLabels.redo ? `Redo ${historyLabels.redo}` : null,
    undoSceneEdit, redoSceneEdit,
  };
}
