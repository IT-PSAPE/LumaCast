import { useEffect, useRef, useState } from 'react';
import { listInputDevices, type InputCaptureKind, type InputDeviceOption } from './helpers';

/**
 * Camera and microphone enumeration. `deviceRevision` increments whenever the
 * OS reports a device change so restore effects retry; `onDeviceChange` lets
 * the caller clear its own retry bookkeeping first.
 */
export function useInputDevices(onDeviceChange: () => void) {
  const [inputDeviceOptions, setInputDeviceOptions] = useState<Record<InputCaptureKind, InputDeviceOption[]>>({ camera: [], microphone: [] });
  const [inputDeviceRevision, setInputDeviceRevision] = useState(0);
  const onDeviceChangeRef = useRef(onDeviceChange);
  onDeviceChangeRef.current = onDeviceChange;

  useEffect(() => {
    let active = true;
    const refreshDevices = () => {
      onDeviceChangeRef.current();
      setInputDeviceRevision((revision) => revision + 1);
      for (const kind of ['camera', 'microphone'] as const) {
        void listInputDevices(kind).then((devices) => {
          if (active) setInputDeviceOptions((current) => ({ ...current, [kind]: devices }));
        }).catch(() => undefined);
      }
    };
    navigator.mediaDevices.addEventListener('devicechange', refreshDevices);
    return () => {
      active = false;
      navigator.mediaDevices.removeEventListener('devicechange', refreshDevices);
    };
  }, []);

  return { inputDeviceOptions, setInputDeviceOptions, inputDeviceRevision };
}
