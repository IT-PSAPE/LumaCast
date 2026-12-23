import { Headphones } from '@phosphor-icons/react';
import { Field, Checkbox, Label, ListRow, Modal, Button, ScrollArea, Select, Tile } from '@lumacast/ui';
import { WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE, type CaptureAudioMode } from '@lumacast/stream-model';
import type { AudioApplicationOption, CaptureCursorMode, DesktopSourceOption } from '@lumacast/stream-model';
import { explicitAudioInputDevices, type InputDeviceOption, type UseCaptureResult } from '../features/capture';

const CURSOR_MODE_OPTIONS: ReadonlyArray<{ value: CaptureCursorMode; label: string }> = [
  { value: 'always', label: 'Always' },
  { value: 'motion', label: 'Only when moving' },
  { value: 'never', label: 'Never' },
];

type CapturePickerState = Pick<UseCaptureResult,
  | 'supportsSystemAudio' | 'supportsApplicationAudio' | 'captureAudioMode' | 'setCaptureAudioMode' | 'captureAudioApplications'
  | 'captureAudioApplicationLoading' | 'selectedCaptureAudioApplication' | 'onLoadCaptureAudioApplications' | 'onSelectCaptureAudioApplication'
  | 'captureCursorMode' | 'setCaptureCursorMode' | 'addDesktopCapture'>;
type CaptureKind = 'screen' | 'window' | 'audio';

const EMPTY_NOTE = 'text-label-sm col-span-full grid min-h-width-xs place-items-center text-tertiary';
const SETTINGS = 'flex flex-none flex-col gap-3 border-t border-[var(--border-color-secondary)] px-5 py-4';

const applicationOptionValue = (application: AudioApplicationOption): string => `${application.pid}:${application.path}`;

/** The displays or windows to choose from. */
export function CaptureTiles({ kind, capture, options, working }: { kind: CaptureKind; capture: CapturePickerState; options: DesktopSourceOption[]; working: boolean }) {
  const canCapture = kind === 'window' || capture.captureAudioMode !== 'application' || capture.selectedCaptureAudioApplication !== null;
  return <div className="grid grid-cols-[repeat(auto-fill,minmax(var(--spacing-width-xs),1fr))] gap-1">
    {options.length === 0
      ? <div className={EMPTY_NOTE}>No {kind === 'window' ? 'windows' : 'displays'} are available.</div>
      : options.map((option) => <Tile key={option.id} title={option.name} disabled={working || !canCapture} onClick={() => void capture.addDesktopCapture(option)}>
        <Tile.Media aspect="16 / 9" className="bg-black"><img className="block size-full object-contain" src={option.thumbnail} alt="" /></Tile.Media>
        <Tile.Caption className="p-2">{option.name}</Tile.Caption>
      </Tile>)}
  </div>;
}

/** Sound and cursor settings for the display or window about to be captured. */
export function CaptureSettings({ kind, capture, working }: { kind: CaptureKind; capture: CapturePickerState; working: boolean }) {
  const {
    supportsSystemAudio, supportsApplicationAudio, captureAudioMode, setCaptureAudioMode, captureAudioApplications, captureAudioApplicationLoading,
    selectedCaptureAudioApplication, onLoadCaptureAudioApplications, onSelectCaptureAudioApplication, captureCursorMode, setCaptureCursorMode,
  } = capture;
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

  return (
    <>
        {kind === 'window' && <div className="flex flex-col gap-2 border-t border-[var(--border-color-secondary)] px-5 py-4">
          <div className="flex min-h-row-sm items-center gap-2">
            <Checkbox label="Capture audio" checked={false} disabled onCheckedChange={() => undefined} />
            <Headphones className="size-icon-md ml-auto text-tertiary" />
          </div>
          <div className="text-body-sm text-secondary">{WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE}</div>
        </div>}
        {kind === 'screen' && hasAudioChoices && <div className={SETTINGS}>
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
        {kind !== 'audio' && <div className="text-label-sm flex min-h-row-lg flex-none items-center justify-between gap-2 border-t border-secondary px-5 text-secondary"><span>Capture Cursor</span><Field labelPlacement="hidden">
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
    </>
  );
}

/** Chooses another display or window for a source that is already in the project. */
export function CapturePicker({ kind, connected, options, capture, working, onClose }: {
  kind: CaptureKind;
  connected: boolean;
  options: DesktopSourceOption[];
  capture: CapturePickerState;
  working: boolean;
  onClose: () => void;
}) {
  return (
    <Modal open onClose={onClose} closeDisabled={working}><Modal.Header><Modal.Title>{connected ? 'Change capture' : 'Reconnect capture'}</Modal.Title></Modal.Header>
      <ScrollArea className="min-h-width-sm flex-1" viewportClassName="[&>div]:p-4"><CaptureTiles kind={kind} capture={capture} options={options} working={working} /></ScrollArea>
      <CaptureSettings kind={kind} capture={capture} working={working} />
      <Modal.Footer><Button size="lg" disabled={working} onClick={onClose}>Cancel</Button></Modal.Footer>
    </Modal>
  );
}

const CHOICE_ROW = 'min-h-row-lg border border-primary bg-secondary';

export function InputDeviceList({ devices, working, onChoose }: { devices: InputDeviceOption[]; working: boolean; onChoose: (device: InputDeviceOption) => void }) {
  if (devices.length === 0) return <div className={EMPTY_NOTE}>No devices are available.</div>;
  return <div className="flex flex-col gap-1">
    {devices.map((device) => <ListRow key={device.deviceId || device.label} as="button" title={device.label} disabled={working} className={CHOICE_ROW} onClick={() => onChoose(device)}>
      <ListRow.Content><Label.sm tone="primary">{device.label}</Label.sm></ListRow.Content>
    </ListRow>)}
  </div>;
}

export function CameraAudioSettings({ capture, working }: {
  capture: Pick<UseCaptureResult, 'inputDeviceOptions' | 'cameraAudioEnabled' | 'setCameraAudioEnabled' | 'cameraAudioDeviceId' | 'setCameraAudioDeviceId'>;
  working: boolean;
}) {
  return <div className={SETTINGS}>
    <Checkbox label="Capture audio" checked={capture.cameraAudioEnabled} disabled={working} onCheckedChange={capture.setCameraAudioEnabled} />
    {capture.cameraAudioEnabled && <Field labelPlacement="inline" disabled={working}>
      <Field.Label>Audio input</Field.Label>
      <Select size="sm" disabled={working} value={capture.cameraAudioDeviceId} onValueChange={capture.setCameraAudioDeviceId}>
        {[
          { value: '', label: 'Select an audio input' },
          ...explicitAudioInputDevices(capture.inputDeviceOptions.microphone).map((device) => ({ value: device.deviceId, label: device.label })),
        ].map((option) => <Select.Option key={option.value} value={option.value}>{option.label}</Select.Option>)}
      </Select>
    </Field>}
  </div>;
}

export function ApplicationAudioList({ options, working, onChoose }: { options: AudioApplicationOption[]; working: boolean; onChoose: (application: AudioApplicationOption) => void }) {
  return <>
    <p className="text-body-sm text-secondary">Captures audio from the selected app, including its other windows.</p>
    {options.length === 0
      ? <div className={EMPTY_NOTE}>No apps with audio sessions are available.</div>
      : <div className="flex flex-col gap-1">{options.map((application) => <ListRow key={applicationOptionValue(application)} as="button" title={application.path} disabled={working} className={CHOICE_ROW} onClick={() => onChoose(application)}>
        <ListRow.Content><Label.sm tone="primary">{application.name}</Label.sm></ListRow.Content>
      </ListRow>)}</div>}
  </>;
}

/** Chooses another application for an application-audio source that is already in the project. */
export function ApplicationAudioPicker({ options, connected, working, onChoose, onClose }: {
  options: AudioApplicationOption[];
  connected: boolean;
  working: boolean;
  onChoose: (application: AudioApplicationOption) => void;
  onClose: () => void;
}) {
  return (
    <Modal open size="sm" onClose={onClose} closeDisabled={working}><Modal.Header><Modal.Title>{connected ? 'Change application' : 'Reconnect application'}</Modal.Title></Modal.Header>
      <ScrollArea className="max-h-[55vh] min-h-width-xs flex-1" viewportClassName="[&>div]:flex [&>div]:flex-col [&>div]:gap-3 [&>div]:p-4">
        <ApplicationAudioList options={options} working={working} onChoose={onChoose} />
      </ScrollArea>
      <Modal.Footer><Button size="lg" disabled={working} onClick={onClose}>Cancel</Button></Modal.Footer>
    </Modal>
  );
}
