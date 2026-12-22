import { useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { StreamProject, StreamSource } from '@lumacast/stream-model';
import { friendlyError } from '../../shared/friendly-error';
import { getOriginSourceId, toRuntimeSource } from '../../source/source-runtime';
import { createSource } from '../../shared/source-factory';
import {
  audioInputCaptureConstraints,
  explicitAudioInputDevices,
  getInputCaptureStream,
  inputCaptureConstraints,
  listInputDevices,
  pairedCameraAudioDeviceId,
  type InputCaptureKind,
  type InputDeviceOption,
} from './helpers';
import { CaptureOperationCancelled, isCaptureOperationCancelled } from './capture-support';

export interface UseInputCaptureParams {
  project: StreamProject | null;
  working: boolean;
  setWorking: Dispatch<SetStateAction<boolean>>;
  setActionError: (message: string) => void;
  closeSourceMenu: () => void;
  addToActiveScene: (source: StreamSource) => StreamSource;
  updateSource: (sourceId: string, update: (source: StreamSource) => StreamSource) => void;
  captureSessionGeneration: RefObject<number>;
  runtimes: RefObject<Map<string, MediaStream>>;
  attachRuntime: (source: StreamSource, stream: MediaStream) => Promise<void>;
  isVisibleInDraft: (source: StreamSource) => boolean;
  reportCameraAudioFailure: (runtimeId: string, error: unknown) => void;
  inputDeviceOptions: Record<InputCaptureKind, InputDeviceOption[]>;
  setInputDeviceOptions: Dispatch<SetStateAction<Record<InputCaptureKind, InputDeviceOption[]>>>;
}

/**
 * Camera and microphone source flows: the device picker, adding a device,
 * switching devices and changing camera audio/resolution on a live source.
 */
export function useInputCapture(params: UseInputCaptureParams) {
  const {
    project, working, setWorking, setActionError, closeSourceMenu, addToActiveScene, updateSource, captureSessionGeneration,
    runtimes, attachRuntime, isVisibleInDraft, reportCameraAudioFailure, inputDeviceOptions, setInputDeviceOptions,
  } = params;
  const [inputDevicePicker, setInputDevicePicker] = useState<InputCaptureKind | null>(null);
  const [cameraAudioEnabled, setCameraAudioEnabled] = useState(true);
  const [cameraAudioDeviceId, setCameraAudioDeviceId] = useState('');

  const openInputDevicePicker = async (kind: InputCaptureKind) => {
    if (working) return;
    setWorking(true);
    closeSourceMenu();
    setActionError('');
    let permissionStream: MediaStream | null = null;
    try {
      permissionStream = await navigator.mediaDevices.getUserMedia(inputCaptureConstraints(kind));
      permissionStream.getTracks().forEach((track) => track.stop());
      permissionStream = null;
      const devices = await listInputDevices(kind);
      setInputDeviceOptions((current) => ({ ...current, [kind]: devices }));
      if (kind === 'camera') {
        const audioDevices = await listInputDevices('microphone').catch(() => []);
        setInputDeviceOptions((current) => ({ ...current, microphone: audioDevices }));
        setCameraAudioEnabled(true);
        setCameraAudioDeviceId('');
      }
      setInputDevicePicker(kind);
      if (devices.length === 0) setActionError(`No ${kind === 'camera' ? 'cameras' : 'microphones'} are available.`);
    } catch (error) {
      permissionStream?.getTracks().forEach((track) => track.stop());
      setActionError(`Could not list ${kind === 'camera' ? 'cameras' : 'microphones'}: ${friendlyError(error)}`);
    } finally { setWorking(false); }
  };

  const chooseInputDevice = async (device: InputDeviceOption) => {
    const kind = inputDevicePicker;
    if (!kind || !project || working) return;
    const pairedAudioDeviceId = kind === 'camera' ? pairedCameraAudioDeviceId(device, inputDeviceOptions.microphone) : undefined;
    const selectedAudioDeviceId = kind === 'camera' ? (cameraAudioDeviceId || pairedAudioDeviceId) : undefined;
    if (kind === 'camera' && cameraAudioEnabled && !selectedAudioDeviceId) {
      setActionError(explicitAudioInputDevices(inputDeviceOptions.microphone).length === 0
        ? 'No audio input is available. Turn off Capture audio to add this camera without sound.'
        : 'Select an audio input or turn off Capture audio.');
      return;
    }
    const generation = captureSessionGeneration.current;
    setWorking(true);
    setActionError('');
    let stream: MediaStream | null = null;
    let audioError: unknown;
    try {
      const acquired = await getInputCaptureStream(kind, device.deviceId || undefined, undefined, kind === 'camera' && cameraAudioEnabled, selectedAudioDeviceId);
      stream = acquired.stream;
      audioError = acquired.audioError;
      if (generation !== captureSessionGeneration.current) throw new CaptureOperationCancelled();
      const label = stream.getVideoTracks()[0]?.label || stream.getTracks()[0]?.label || device.label;
      const source = createSource(kind, project.output, label, {
        ...(device.deviceId ? { deviceId: device.deviceId } : {}),
        ...(kind === 'camera' ? { captureAudioEnabled: cameraAudioEnabled, ...(selectedAudioDeviceId ? { audioDeviceId: selectedAudioDeviceId } : {}) } : {}),
      });
      await attachRuntime(source, stream);
      if (generation !== captureSessionGeneration.current) throw new CaptureOperationCancelled();
      addToActiveScene(source);
      setInputDevicePicker(null);
      if (audioError) reportCameraAudioFailure(toRuntimeSource(source).id, audioError);
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      if (!isCaptureOperationCancelled(error)) setActionError(`Could not start ${kind === 'camera' ? 'camera' : 'microphone'}: ${friendlyError(error)}`);
    } finally { setWorking(false); }
  };

  const switchInputDevice = async (source: StreamSource, deviceId: string | undefined) => {
    if ((source.kind !== 'camera' && source.kind !== 'microphone') || working) return;
    const generation = captureSessionGeneration.current;
    const kind = source.kind;
    if (!isVisibleInDraft(source)) {
      const label = inputDeviceOptions[kind].find((option) => option.deviceId === deviceId)?.label ?? source.name;
      updateSource(getOriginSourceId(source), (current) => ({ ...current, name: label, deviceId }));
      return;
    }
    setWorking(true);
    setActionError('');
    let stream: MediaStream | null = null;
    let audioError: unknown;
    try {
      const acquired = await getInputCaptureStream(kind, deviceId, source, source.captureAudioEnabled === true, source.audioDeviceId);
      stream = acquired.stream;
      audioError = acquired.audioError;
      if (generation !== captureSessionGeneration.current) throw new CaptureOperationCancelled();
      const label = stream.getTracks()[0]?.label || source.name;
      const nextSource = { ...source, name: label, deviceId };
      await attachRuntime(nextSource, stream);
      if (generation !== captureSessionGeneration.current) throw new CaptureOperationCancelled();
      updateSource(getOriginSourceId(source), (current) => ({ ...current, name: label, deviceId }));
      const devices = await listInputDevices(kind).catch(() => null);
      if (generation !== captureSessionGeneration.current) throw new CaptureOperationCancelled();
      if (devices) setInputDeviceOptions((current) => ({ ...current, [kind]: devices }));
      if (kind === 'camera') {
        const audioDevices = await listInputDevices('microphone').catch(() => null);
        if (generation !== captureSessionGeneration.current) throw new CaptureOperationCancelled();
        if (audioDevices) setInputDeviceOptions((current) => ({ ...current, microphone: audioDevices }));
      }
      if (kind === 'camera' && audioError) reportCameraAudioFailure(toRuntimeSource(nextSource).id, audioError);
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      if (!isCaptureOperationCancelled(error)) setActionError(`Could not switch ${kind === 'camera' ? 'camera' : 'microphone'}: ${friendlyError(error)}`);
    } finally { setWorking(false); }
  };

  const updateCameraAudioSettings = async (
    source: StreamSource,
    settings: Pick<StreamSource, 'captureAudioEnabled' | 'audioDeviceId'>,
  ) => {
    if (source.kind !== 'camera' || working) return;
    if (!isVisibleInDraft(source)) {
      updateSource(getOriginSourceId(source), (current) => ({ ...current, ...settings }));
      return;
    }
    const nextSource = { ...source, ...settings };
    const runtimeId = toRuntimeSource(source).id;
    const currentStream = runtimes.current.get(runtimeId);
    const videoTracks = currentStream?.getVideoTracks().map((track) => track.clone()) ?? [];
    if (videoTracks.length === 0) {
      updateSource(getOriginSourceId(source), (current) => ({ ...current, ...settings }));
      return;
    }
    setWorking(true);
    setActionError('');
    const generation = captureSessionGeneration.current;
    let nextStream = new MediaStream(videoTracks);
    let audioError: unknown;
    try {
      if (settings.captureAudioEnabled) {
        if (!settings.audioDeviceId) {
          audioError = new Error('Select an audio input to capture camera sound.');
        } else {
          try {
            const audioInput = await navigator.mediaDevices.getUserMedia(audioInputCaptureConstraints(settings.audioDeviceId));
            const tracks = audioInput.getAudioTracks();
            if (tracks.length === 0) {
              audioInput.getTracks().forEach((track) => track.stop());
              audioError = new Error('The selected audio input did not provide an audio track.');
            } else {
              nextStream = new MediaStream([...videoTracks, ...tracks]);
            }
          } catch (error) {
            audioError = error;
          }
        }
      }
      if (generation !== captureSessionGeneration.current) throw new CaptureOperationCancelled();
      await attachRuntime(nextSource, nextStream);
      if (generation !== captureSessionGeneration.current) throw new CaptureOperationCancelled();
      updateSource(getOriginSourceId(source), (current) => ({ ...current, ...settings }));
      if (audioError) reportCameraAudioFailure(toRuntimeSource(nextSource).id, audioError);
    } catch (error) {
      nextStream.getTracks().forEach((track) => track.stop());
      if (!isCaptureOperationCancelled(error)) setActionError(`Camera audio settings could not be changed: ${friendlyError(error)}`);
    } finally { setWorking(false); }
  };

  const updateCameraCaptureSettings = async (
    source: StreamSource,
    settings: Pick<StreamSource, 'cameraResolution' | 'cameraFrameRate'>,
  ) => {
    if (source.kind !== 'camera' || working) return;
    if (!isVisibleInDraft(source)) {
      updateSource(getOriginSourceId(source), (current) => ({ ...current, ...settings }));
      return;
    }
    const nextSource = { ...source, ...settings };
    const runtimeId = toRuntimeSource(source).id;
    if (!runtimes.current.has(runtimeId)) {
      updateSource(getOriginSourceId(source), (current) => ({ ...current, ...settings }));
      return;
    }
    setWorking(true);
    const generation = captureSessionGeneration.current;
    setActionError('');
    let stream: MediaStream | null = null;
    let audioError: unknown;
    try {
      const acquired = await getInputCaptureStream('camera', source.deviceId, nextSource, source.captureAudioEnabled === true, source.audioDeviceId);
      stream = acquired.stream;
      audioError = acquired.audioError;
      if (generation !== captureSessionGeneration.current) throw new CaptureOperationCancelled();
      await attachRuntime(nextSource, stream);
      if (generation !== captureSessionGeneration.current) throw new CaptureOperationCancelled();
      // While the old stream was open the camera could only offer its current mode, so a larger size waits for its release.
      const video = inputCaptureConstraints('camera', source.deviceId, nextSource).video;
      if (typeof video === 'object') await stream.getVideoTracks()[0]?.applyConstraints(video).catch(() => undefined);
      if (generation !== captureSessionGeneration.current) throw new CaptureOperationCancelled();
      updateSource(getOriginSourceId(source), (current) => ({ ...current, ...settings }));
      if (audioError) reportCameraAudioFailure(toRuntimeSource(nextSource).id, audioError);
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      if (!isCaptureOperationCancelled(error)) setActionError(`Could not change camera settings: ${friendlyError(error)}`);
    } finally { setWorking(false); }
  };

  const resetInputCapture = () => {
    setInputDevicePicker(null);
    setCameraAudioEnabled(true);
    setCameraAudioDeviceId('');
  };

  return {
    inputDevicePicker, setInputDevicePicker, cameraAudioEnabled, setCameraAudioEnabled, cameraAudioDeviceId, setCameraAudioDeviceId,
    openInputDevicePicker, chooseInputDevice, switchInputDevice, updateCameraAudioSettings, updateCameraCaptureSettings, resetInputCapture,
  };
}
