import type { Dispatch, SetStateAction } from 'react';
import { Headphones } from '@phosphor-icons/react';
import { Field, Checkbox, Label, ListRow, Modal, Button, ScrollArea, Select, Tile, CaretDown  } from '@lumacast/ui';
import { WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE, type CaptureAudioMode } from '@lumacast/stream-model';
import type { AudioApplicationOption, CaptureCursorMode, DesktopSourceOption } from '@lumacast/stream-model';
import { explicitAudioInputDevices, type InputCaptureKind, type InputDeviceOption } from '../features/capture';

const CURSOR_MODE_OPTIONS: ReadonlyArray<{ value: CaptureCursorMode; label: string }> = [
  { value: 'always', label: 'Always' },
  { value: 'motion', label: 'Only when moving' },
  { value: 'never', label: 'Never' },
];

export interface CapturePickerProps {
  captureOptions: DesktopSourceOption[];
  captureKind: 'screen' | 'window' | 'audio' | null;
  captureTargetSourceId: string | null;
  runtimesSnapshot: ReadonlyMap<string, MediaStream>;
  working: boolean;
  supportsSystemAudio: boolean;
  supportsApplicationAudio: boolean;
  captureAudioMode: CaptureAudioMode;
  setCaptureAudioMode: (mode: CaptureAudioMode) => void;
  captureAudioApplications: AudioApplicationOption[] | null;
  captureAudioApplicationLoading: boolean;
  selectedCaptureAudioApplication: AudioApplicationOption | null;
  onLoadCaptureAudioApplications: () => void;
  onSelectCaptureAudioApplication: (application: AudioApplicationOption | null) => void;
  captureCursorMode: CaptureCursorMode;
  setCaptureCursorMode: Dispatch<SetStateAction<CaptureCursorMode>>;
  onSelect: (option: DesktopSourceOption) => void;
  onClose: () => void;
}

const EMPTY_NOTE = 'text-label-sm col-span-full grid min-h-width-xs place-items-center text-tertiary';

const applicationOptionValue = (application: AudioApplicationOption): string => `${application.pid}:${application.path}`;

export function CapturePicker({
  captureOptions,
  captureKind,
  captureTargetSourceId,
  runtimesSnapshot,
  working,
  supportsSystemAudio,
  supportsApplicationAudio,
  captureAudioMode,
  setCaptureAudioMode,
  captureAudioApplications,
  captureAudioApplicationLoading,
  selectedCaptureAudioApplication,
  onLoadCaptureAudioApplications,
  onSelectCaptureAudioApplication,
  captureCursorMode,
  setCaptureCursorMode,
  onSelect,
  onClose,
}: CapturePickerProps) {
  const hasAudioChoices = supportsSystemAudio || supportsApplicationAudio;
  const audioSourceOptions = [
    ...(supportsApplicationAudio ? [{ value: 'application' as const, label: 'Application audio' }] : []),
    ...(supportsSystemAudio ? [{ value: 'system' as const, label: 'System audio' }] : []),
  ];
  const listedApplications = captureAudioApplications ?? [];
  const selectedApplicationValue = selectedCaptureAudioApplication ? applicationOptionValue(selectedCaptureAudioApplication) : '';
  const applicationOptions = [
    { value: '', label: captureAudioApplicationLoading ? 'Loading applications…' : 'Select an application' },
    ...listedApplications.map((application) => ({ value: applicationOptionValue(application), label: application.name })),
    ...(selectedCaptureAudioApplication && !listedApplications.some((application) => applicationOptionValue(application) === selectedApplicationValue)
      ? [{ value: selectedApplicationValue, label: selectedCaptureAudioApplication.name }]
      : []),
  ];
  const canCapture = captureKind === 'window' || captureAudioMode !== 'application' || selectedCaptureAudioApplication !== null;

  return (
    <Modal open onClose={onClose} closeDisabled={working}><Modal.Header><Modal.Title>{captureTargetSourceId ? (runtimesSnapshot.has(captureTargetSourceId) ? 'Change capture' : 'Reconnect capture') : captureKind === 'audio' ? 'Select a display for audio' : captureKind === 'screen' ? 'Select a display' : 'Select a window'}</Modal.Title></Modal.Header>
        <ScrollArea className="min-h-width-sm flex-1" viewportClassName="[&>div]:grid [&>div]:grid-cols-[repeat(auto-fill,minmax(var(--spacing-width-xs),1fr))] [&>div]:gap-1 [&>div]:p-4">
          {captureOptions.length === 0
            ? <div className={EMPTY_NOTE}>No {captureKind === 'window' ? 'windows' : 'displays'} are available.</div>
            : captureOptions.map((option) => <Tile key={option.id} disabled={working || !canCapture} onClick={() => onSelect(option)}>
              <Tile.Media aspect="16 / 9" className="bg-black"><img className="block size-full object-contain" src={option.thumbnail} alt="" /></Tile.Media>
              <Tile.Caption className="p-2">{option.name}</Tile.Caption>
            </Tile>)}
        </ScrollArea>
        {captureKind === 'window' && <div className="flex flex-col gap-2 border-t border-[var(--border-color-secondary)] px-5 py-4">
          <div className="flex min-h-row-sm items-center gap-2">
            <Checkbox label="Capture audio" checked={false} disabled onCheckedChange={() => undefined} />
            <Headphones className="size-icon-md ml-auto text-tertiary" />
          </div>
          <div className="text-body-sm text-secondary">{WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE}</div>
        </div>}
        {captureKind === 'screen' && hasAudioChoices && <div className="flex flex-col gap-3 border-t border-[var(--border-color-secondary)] px-5 py-4">
          <div className="flex min-h-row-sm items-center gap-2">
            <Checkbox
              label="Capture audio"
              checked={captureAudioMode !== 'off'}
              disabled={working}
              onCheckedChange={(enabled) => {
                if (!enabled) {
                  setCaptureAudioMode('off');
                  return;
                }
                const defaultMode = supportsApplicationAudio ? 'application' : 'system';
                setCaptureAudioMode(defaultMode);
                if (defaultMode === 'application') onLoadCaptureAudioApplications();
              }}
            />
            <Headphones className="size-icon-md ml-auto text-tertiary" />
          </div>
          {captureAudioMode !== 'off' && <>
            <Field labelPlacement="inline" disabled={working || audioSourceOptions.length < 2}>
              <Field.Label>Audio source</Field.Label>
              <Select
                size="sm"
                disabled={working || audioSourceOptions.length < 2}
                value={captureAudioMode}
                onValueChange={(value) => {
                const mode = value as CaptureAudioMode;
                setCaptureAudioMode(mode);
                if (mode === 'application') onLoadCaptureAudioApplications();
              }}
              >
                {audioSourceOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
              </Select>
            </Field>
            {captureAudioMode === 'application' && <>
              <Field
                labelPlacement="inline"
                disabled={working || captureAudioApplicationLoading || (listedApplications.length === 0 && !selectedCaptureAudioApplication)}
              >
                <Field.Label>Application</Field.Label>
                <Select
                  size="sm"
                  disabled={working || captureAudioApplicationLoading || (listedApplications.length === 0 && !selectedCaptureAudioApplication)}
                  value={selectedApplicationValue}
                  onValueChange={(value) => onSelectCaptureAudioApplication(listedApplications.find((application) => applicationOptionValue(application) === value) ?? null)}
                >
                  {applicationOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
                </Select>
              </Field>
              {captureAudioApplications === null && !captureAudioApplicationLoading && <Button size="lg" disabled={working} onClick={onLoadCaptureAudioApplications}>Refresh applications</Button>}
              {captureAudioApplications?.length === 0 && !captureAudioApplicationLoading && <div className={EMPTY_NOTE}>No applications are available.</div>}
            </>}
          </>}
        </div>}
        {captureKind !== 'audio' && <div className="text-label-sm flex min-h-row-lg items-center justify-between gap-2 border-t border-secondary px-5 text-secondary"><span>Capture Cursor</span><Field labelPlacement="hidden">
          <Field.Label>Capture cursor</Field.Label>
          <Select
            className="w-width-xs"
            size="sm"
            value={captureCursorMode}
            onValueChange={setCaptureCursorMode}
          >
            {CURSOR_MODE_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
          </Select>
        </Field></div>}
      <Modal.Footer><Button size="lg" disabled={working} onClick={onClose}>Cancel</Button></Modal.Footer>
    </Modal>
  );
}

export interface InputDevicePickerProps {
  kind: InputCaptureKind;
  devices: InputDeviceOption[];
  audioDevices: InputDeviceOption[];
  captureAudioEnabled: boolean;
  setCaptureAudioEnabled: Dispatch<SetStateAction<boolean>>;
  audioDeviceId: string;
  setAudioDeviceId: Dispatch<SetStateAction<string>>;
  working: boolean;
  onChoose: (device: InputDeviceOption) => void;
  onClose: () => void;
}

export function InputDevicePicker({ kind, devices, audioDevices, captureAudioEnabled, setCaptureAudioEnabled, audioDeviceId, setAudioDeviceId, working, onChoose, onClose }: InputDevicePickerProps) {
  return (
    <Modal open size="sm" onClose={onClose} closeDisabled={working}><Modal.Header><Modal.Title>{`Select a ${kind === 'camera' ? 'camera' : 'microphone'}`}</Modal.Title></Modal.Header>
        <ScrollArea className="max-h-[55vh] min-h-width-xs flex-1" viewportClassName="[&>div]:flex [&>div]:flex-col [&>div]:gap-1 [&>div]:px-4 [&>div]:py-3" viewportProps={{ 'data-device-picker-list': '' }}>
          {devices.length === 0
            ? <div className={EMPTY_NOTE}>No devices are available.</div>
            : devices.map((device) => <ListRow key={device.deviceId || device.label} as="button" disabled={working} className="min-h-row-lg border border-primary bg-secondary" onClick={() => onChoose(device)}>
              <ListRow.Content><Label.sm tone="primary">{device.label}</Label.sm></ListRow.Content>
              <ListRow.Trailing><CaretDown className="size-icon-md" /></ListRow.Trailing>
            </ListRow>)}
        </ScrollArea>
        {kind === 'camera' && <div className="flex flex-col gap-3 border-t border-[var(--border-color-secondary)] px-5 py-4">
          <Checkbox label="Capture audio" checked={captureAudioEnabled} disabled={working} onCheckedChange={setCaptureAudioEnabled} />
          {captureAudioEnabled && <Field labelPlacement="inline" disabled={working}>
            <Field.Label>Audio input</Field.Label>
            <Select
              size="sm"
              disabled={working}
              value={audioDeviceId}
              onValueChange={setAudioDeviceId}
            >
              {[
            { value: '', label: 'Select an audio input' },
            ...explicitAudioInputDevices(audioDevices).map((device) => ({ value: device.deviceId, label: device.label })),
          ].map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
            </Select>
          </Field>}
        </div>}
      <Modal.Footer><Button size="lg" disabled={working} onClick={onClose}>Cancel</Button></Modal.Footer>
    </Modal>
  );
}

export interface ApplicationAudioPickerProps {
  options: AudioApplicationOption[];
  targetSourceId: string | null;
  runtimesSnapshot: ReadonlyMap<string, MediaStream>;
  working: boolean;
  onChoose: (application: AudioApplicationOption) => void;
  onClose: () => void;
}

export function ApplicationAudioPicker({ options, targetSourceId, runtimesSnapshot, working, onChoose, onClose }: ApplicationAudioPickerProps) {
  return (
    <Modal open size="sm" onClose={onClose} closeDisabled={working}><Modal.Header><Modal.Title>{targetSourceId ? (runtimesSnapshot.has(targetSourceId) ? 'Change application' : 'Reconnect application') : 'Select an application'}</Modal.Title></Modal.Header>
        <p className="px-5 pt-4 text-body-sm text-secondary">Captures audio from the selected app, including its other windows.</p>
        <ScrollArea className="max-h-[55vh] min-h-width-xs flex-1" viewportClassName="[&>div]:flex [&>div]:flex-col [&>div]:gap-1 [&>div]:px-4 [&>div]:py-3">
          {options.length === 0
            ? <div className={EMPTY_NOTE}>No apps with audio sessions are available.</div>
            : options.map((application) => <ListRow key={`${application.pid}:${application.path}`} as="button" disabled={working} className="min-h-row-lg border border-primary bg-secondary" onClick={() => onChoose(application)}>
              <ListRow.Content><Label.sm tone="primary" title={application.path}>{application.name}</Label.sm></ListRow.Content>
              <ListRow.Trailing><CaretDown className="size-icon-md" /></ListRow.Trailing>
            </ListRow>)}
        </ScrollArea>
      <Modal.Footer><Button size="lg" disabled={working} onClick={onClose}>Cancel</Button></Modal.Footer>
    </Modal>
  );
}
