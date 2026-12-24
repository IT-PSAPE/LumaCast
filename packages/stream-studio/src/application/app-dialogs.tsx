import type { Dispatch, SetStateAction } from 'react';
import type { VideoEncoderFamily } from '@lumacast/stream-model';
import { NdiDialog } from '../dialogs/ndi-dialog';
import { NameDialog } from '../dialogs/name-dialog';
import { StreamDialog } from '../dialogs/stream-dialog';
import { ApplicationAudioPicker, CapturePicker } from '../dialogs/pickers';
import { AboutDialog, ShortcutsDialog } from '../dialogs/info-dialogs';
import { useWorkbenchContext } from './workbench-context';

export interface AppDialogsProps {
  appName: string;
  ndiOutputDialogOpen: boolean;
  setNdiOutputDialogOpen: Dispatch<SetStateAction<boolean>>;
  shortcutsDialogOpen: boolean;
  setShortcutsDialogOpen: Dispatch<SetStateAction<boolean>>;
  aboutDialogOpen: boolean;
  setAboutDialogOpen: Dispatch<SetStateAction<boolean>>;
  appVersion: string | undefined;
  videoEncoderOptions: ReadonlyArray<{ value: VideoEncoderFamily; label: string }>;
  systemVideoEncoder: VideoEncoderFamily | null;
}

/** Every modal the shell can open: NDI, scene/collection/profile names, stream, pickers for existing sources, shortcuts and About. */
export function AppDialogs({
  appName, ndiOutputDialogOpen, setNdiOutputDialogOpen, shortcutsDialogOpen, setShortcutsDialogOpen, aboutDialogOpen, setAboutDialogOpen,
  appVersion, videoEncoderOptions, systemVideoEncoder,
}: AppDialogsProps) {
  const { api, platform, working, features, runtime } = useWorkbenchContext();
  const { workspace, scenes, streaming, capture, ndi, program } = features;
  const { project, activeScene, providerOperationCount, editorRuntimes } = runtime;
  return <>
    {ndiOutputDialogOpen && <NdiDialog api={api.ndi} appName={appName} onClose={() => setNdiOutputDialogOpen(false)}
      sending={ndi.studioOwnsSender && ndi.sending} starting={ndi.studioOwnsSender && ndi.starting} stopping={ndi.studioOwnsSender && ndi.stopping}
      inUse={ndi.sendOwner !== null && !ndi.studioOwnsSender} onStart={ndi.startSending} onStop={ndi.stopSending}
      activeFormat={ndi.studioOwnsSender ? ndi.activeFormat : null}
      output={program.programProject?.output} />}

    {scenes.sceneDialog && <NameDialog
      noun="Scene"
      mode={scenes.sceneDialog}
      name={scenes.sceneNameDraft}
      setName={scenes.setSceneNameDraft}
      nameMaxLength={120}
      deleteCopy={`Delete “${activeScene.name}” and remove its sources from this scene collection?`}
      onSubmit={scenes.sceneDialog === 'rename' ? scenes.renameActiveScene : scenes.deleteActiveScene}
      onClose={() => scenes.setSceneDialog(null)}
    />}

    {workspace.collectionDialog && <NameDialog
      noun="Collection"
      mode={workspace.collectionDialog}
      name={workspace.collectionNameDraft}
      setName={workspace.setCollectionNameDraft}
      nameMaxLength={80}
      deleteCopy={`Delete “${workspace.activeCollection?.name}”? Its scene collection will be removed. Imported media remains available to other collections.`}
      error={workspace.collectionError}
      working={working}
      deleteDisabled={workspace.collections.length <= 1}
      onSubmit={() => void workspace.submitCollectionDialog()}
      onClose={() => workspace.setCollectionDialog(null)}
    />}

    {workspace.profileDialog && <NameDialog
      noun="Profile"
      mode={workspace.profileDialog}
      name={workspace.profileNameDraft}
      setName={workspace.setProfileNameDraft}
      nameMaxLength={80}
      deleteCopy={`Delete “${workspace.activeProfile?.name}”? Output settings and hotkeys saved in this profile will be removed.`}
      error={workspace.profileError}
      working={working}
      deleteDisabled={workspace.profiles.length <= 1}
      onSubmit={() => void workspace.submitProfileDialog()}
      onClose={() => workspace.setProfileDialog(null)}
    />}

    {streaming.streamDialogOpen && <StreamDialog
      project={project}
      setProjectValue={workspace.setProjectValue}
      platform={platform}
      working={working || streaming.isActive() || providerOperationCount > 0}
      settings={streaming.streamServiceSettings}
      saveError={streaming.streamSettingsSaveError}
      onChangeSettings={(next) => {
        if (!streaming.isActive()) streaming.setStreamServiceSettings(next);
      }}
      videoEncoderOptions={videoEncoderOptions}
      systemVideoEncoder={systemVideoEncoder}
      onSubmit={streaming.goLive}
      onClose={() => streaming.setStreamDialogOpen(false)}
    />}

    {capture.captureOptions && capture.captureKind && capture.captureTargetSourceId && <CapturePicker
      kind={capture.captureKind}
      connected={editorRuntimes.has(capture.captureTargetSourceId)}
      options={capture.captureOptions}
      capture={capture}
      working={working}
      onClose={capture.resetPicker}
    />}

    {capture.applicationAudioOptions && capture.applicationAudioTargetSourceId && <ApplicationAudioPicker
      options={capture.applicationAudioOptions}
      connected={editorRuntimes.has(capture.applicationAudioTargetSourceId)}
      working={working}
      onChoose={(application) => void capture.chooseAudioApplication(application)}
      onClose={() => { capture.setApplicationAudioOptions(null); capture.setApplicationAudioTargetSourceId(null); }}
    />}

    {shortcutsDialogOpen && <ShortcutsDialog platform={platform} onClose={() => setShortcutsDialogOpen(false)} />}

    {aboutDialogOpen && <AboutDialog appName={appName} version={appVersion} onClose={() => setAboutDialogOpen(false)} />}
  </>;
}
