import { useCallback, useEffect, useRef, useState } from 'react';
import { SILENT_LEVEL, type StereoLevel } from '../../audio/audio-meter-model';
import { createMeterLevels } from '../../audio/meter-levels';
import { AudioMixerEngine } from '../../audio/audio-mixer';
import { audioOutputDeviceOptions, type AudioOutputDeviceOption } from '../../audio/audio-output-devices';
import { createDefaultStreamAudioSettings, type StreamAPI, type StreamAudioSettings } from '@lumacast/stream-model';
import { friendlyError } from '../../shared/friendly-error';
import { monitoringDeviceError } from './helpers';

/**
 * Owns the shared `AudioMixerEngine`, its monitoring-output settings, the
 * audio output device list and the polled level meters.
 */
export function useAudioMixer(api: StreamAPI) {
  const [audioSettings, setAudioSettings] = useState<StreamAudioSettings>(createDefaultStreamAudioSettings);
  const [audioOutputDevices, setAudioOutputDevices] = useState<AudioOutputDeviceOption[]>([]);
  const [audioSettingsError, setAudioSettingsError] = useState('');
  const [meterLevels] = useState(() => createMeterLevels());
  const mixer = useRef<AudioMixerEngine | null>(null);
  const audioSettingsRef = useRef(audioSettings);
  audioSettingsRef.current = audioSettings;

  const refreshAudioOutputDevices = useCallback(async () => {
    try {
      setAudioOutputDevices(audioOutputDeviceOptions(await navigator.mediaDevices.enumerateDevices()));
    } catch {
      setAudioSettingsError('Audio output devices could not be listed.');
    }
  }, []);

  const ensureMixer = useCallback(() => {
    if (!mixer.current) {
      mixer.current = new AudioMixerEngine();
      const selectedDeviceId = audioSettingsRef.current.monitoringDeviceId;
      if (selectedDeviceId) {
        void mixer.current.setMonitoringDevice(selectedDeviceId).then(() => setAudioSettingsError(''))
          .catch((error) => setAudioSettingsError(monitoringDeviceError(error)));
      }
    }
    return mixer.current;
  }, []);

  const updateMonitoringDevice = async (monitoringDeviceId: string) => {
    const nextSettings = { monitoringDeviceId };
    audioSettingsRef.current = nextSettings;
    setAudioSettings(nextSettings);
    setAudioSettingsError('');
    try {
      await api.saveAudioSettings(nextSettings);
    } catch (error) {
      setAudioSettingsError(`Audio settings could not be saved: ${friendlyError(error)}`);
      throw error;
    }
    if (!mixer.current) return;
    try {
      await mixer.current.setMonitoringDevice(monitoringDeviceId);
    } catch (error) {
      setAudioSettingsError(monitoringDeviceError(error));
    }
  };

  /** Detaches and closes the engine; a later `ensureMixer` creates a fresh one. */
  const releaseMixer = useCallback(() => {
    const previousMixer = mixer.current;
    mixer.current = null;
    void previousMixer?.close();
  }, []);

  useEffect(() => {
    let active = true;
    void api.loadAudioSettings().then((settings) => {
      if (!active) return;
      audioSettingsRef.current = settings;
      setAudioSettings(settings);
      if (settings.monitoringDeviceId && mixer.current) {
        void mixer.current.setMonitoringDevice(settings.monitoringDeviceId).then(() => setAudioSettingsError(''))
          .catch((error) => setAudioSettingsError(monitoringDeviceError(error)));
      }
    }).catch((error) => {
      if (active) setAudioSettingsError(`Audio settings could not be loaded: ${friendlyError(error)}`);
    });
    return () => { active = false; };
  }, [api]);

  useEffect(() => {
    let active = true;
    const refreshDevices = () => {
      void navigator.mediaDevices.enumerateDevices().then((devices) => {
        if (!active) return;
        const options = audioOutputDeviceOptions(devices);
        setAudioOutputDevices(options);
        const selectedId = audioSettingsRef.current.monitoringDeviceId;
        const engine = mixer.current;
        if (!engine || !selectedId) return;
        if (options.some((device) => device.deviceId === selectedId)) {
          void engine.setMonitoringDevice(selectedId).then(() => setAudioSettingsError(''))
            .catch((error) => setAudioSettingsError(monitoringDeviceError(error)));
        } else {
          void engine.setMonitoringDevice('').catch(() => undefined);
          setAudioSettingsError('Saved monitoring device is unavailable. Using System Default.');
        }
      }).catch(() => {
        if (active) setAudioSettingsError('Audio output devices could not be listed.');
      });
    };
    refreshDevices();
    navigator.mediaDevices.addEventListener('devicechange', refreshDevices);
    return () => {
      active = false;
      navigator.mediaDevices.removeEventListener('devicechange', refreshDevices);
    };
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!meterLevels.observed()) return;
      meterLevels.update((current) => {
        const next: Record<string, StereoLevel> = {};
        for (const sourceId of mixer.current?.sourceIds() ?? []) {
          const level = mixer.current?.level(sourceId) ?? SILENT_LEVEL;
          const previous = current[sourceId];
          // An unchanged channel keeps its object, so its meter does not render.
          next[sourceId] = previous?.left === level.left && previous.right === level.right ? previous : level;
        }
        const ids = Object.keys(next);
        return ids.length === Object.keys(current).length && ids.every((id) => current[id] === next[id]) ? current : next;
      });
    }, 80);
    return () => window.clearInterval(timer);
  }, [meterLevels]);

  return {
    mixer, ensureMixer, releaseMixer,
    audioSettings, audioOutputDevices, audioSettingsError,
    updateMonitoringDevice, refreshAudioOutputDevices,
    meterLevels,
  };
}
