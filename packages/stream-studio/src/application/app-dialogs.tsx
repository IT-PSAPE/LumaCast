import type { Dispatch, SetStateAction } from 'react';
import type { VideoEncoderFamily } from '@lumacast/stream-model';
import { createSource } from '../shared/source-factory';
import { NdiDialog } from '../dialogs/ndi-dialog';
import { NameDialog } from '../dialogs/name-dialog';
import { StreamDialog } from '../dialogs/stream-dialog';
import { BrowserSourceDialog } from '../dialogs/workspace-dialogs';
import { ApplicationAudioPicker, CapturePicker, InputDevicePicker } from '../dialogs/pickers';
import { AboutDialog, ShortcutsDialog } from '../dialogs/info-dialogs';
import { useWorkbenchContext } from './workbench-context';

export interface AppDialogsProps {
  appName: string;
  ndiDialog: 'input' | 'output' | null;
  setNdiDialog: Dispatch<SetStateAction<'input' | 'output' | null>>;
  shortcutsDialogOpen: boolean;
  setShortcutsDialogOpen: Dispatch<SetStateAction<boolean>>;
  aboutDialogOpen: boolean;
  setAboutDialogOpen: Dispatch<SetStateAction<boolean>>;
  appVersion: string | undefined;
  videoEncoderOptions: ReadonlyArray<{ value: VideoEncoderFamily; label: string }>;
  systemVideoEncoder: VideoEncoderFamily | null;
}

/** Every modal the shell can open: NDI, scene/collection/profile names, browser source, stream, pickers, shortcuts and About. */
export function AppDialogs({
  appName, ndiDialog, setNdiDialog, shortcutsDialogOpen, setShortcutsDialogOpen, aboutDialogOpen, setAboutDialogOpen,
  appVersion, videoEncoderOptions, systemVideoEncoder,
}: AppDialogsProps) {
  const { api, platform, working, features, runtime } = useWorkbenchContext();
  const { workspace, scenes, sources, streaming, capture, ndi, program } = features;
  const { project, activeScene, providerOperationCount, editorRuntimes } = runtime;
  return <>
    {ndiDialog && <NdiDialog api={api.ndi} appName={appName} mode={ndiDialog} onClose={() => setNdiDialog(null)}
      sending={ndi.studioOwnsSender && ndi.sending} starting={ndi.studioOwnsSender && ndi.starting} stopping={ndi.studioOwnsSender && ndi.stopping}
      inUse={ndi.sendOwner !== null && !ndi.studioOwnsSender} onStart={ndi.startSending} onStop={ndi.stopSending}
      activeFormat={ndi.studioOwnsSender ? ndi.activeFormat : null}
      output={program.programProject?.output} onSelect={(choice) => {
        sources.addToActiveScene(createSource('ndi', project.output, choice.name.slice(0, 120),
          { ndiSourceName: choice.name, ndiUrlAddress: choice.urlAddress, captureAudioEnabled: true }));
        setNdiDialog(null);
      }} />}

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

    {sources.browserDialogOpen && <BrowserSourceDialog
      url={sources.browserUrl}
      setUrl={sources.setBrowserUrl}
      onSubmit={sources.addBrowserSource}
      onClose={() => sources.setBrowserDialogOpen(false)}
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

    {capture.captureOptions && <CapturePicker
      captureOptions={capture.captureOptions}
      captureKind={capture.captureKind}
      captureTargetSourceId={capture.captureTargetSourceId}
      runtimesSnapshot={editorRuntimes}
      working={working}
      supportsSystemAudio={capture.supportsSystemAudio}
      supportsApplicationAudio={capture.supportsApplicationAudio}
      captureAudioMode={capture.captureAudioMode}
      setCaptureAudioMode={capture.setCaptureAudioMode}
      captureAudioApplications={capture.captureAudioApplications}
      captureAudioApplicationLoading={capture.captureAudioApplicationLoading}
      selectedCaptureAudioApplication={capture.selectedCaptureAudioApplication}
      onLoadCaptureAudioApplications={capture.onLoadCaptureAudioApplications}
      onSelectCaptureAudioApplication={capture.onSelectCaptureAudioApplication}
      captureCursorMode={capture.captureCursorMode}
      setCaptureCursorMode={capture.setCaptureCursorMode}
      onSelect={(option) => void capture.addDesktopCapture(option)}
      onClose={capture.resetPicker}
    />}

    {capture.inputDevicePicker && <InputDevicePicker
      kind={capture.inputDevicePicker}
      devices={capture.inputDeviceOptions[capture.inputDevicePicker]}
      audioDevices={capture.inputDeviceOptions.microphone}
      captureAudioEnabled={capture.cameraAudioEnabled}
      setCaptureAudioEnabled={capture.setCameraAudioEnabled}
      audioDeviceId={capture.cameraAudioDeviceId}
      setAudioDeviceId={capture.setCameraAudioDeviceId}
      working={working}
      onChoose={(device) => void capture.chooseInputDevice(device)}
      onClose={() => capture.setInputDevicePicker(null)}
    />}

    {capture.applicationAudioOptions && <ApplicationAudioPicker
      options={capture.applicationAudioOptions}
      targetSourceId={capture.applicationAudioTargetSourceId}
      runtimesSnapshot={editorRuntimes}
      working={working}
      onChoose={(application) => void capture.chooseAudioApplication(application)}
      onClose={() => { capture.setApplicationAudioOptions(null); capture.setApplicationAudioTargetSourceId(null); }}
    />}

    {shortcutsDialogOpen && <ShortcutsDialog platform={platform} onClose={() => setShortcutsDialogOpen(false)} />}

    {aboutDialogOpen && <AboutDialog appName={appName} version={appVersion} onClose={() => setAboutDialogOpen(false)} />}
  </>;
}
