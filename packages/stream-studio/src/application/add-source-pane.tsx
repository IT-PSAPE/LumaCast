import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Body, Button, Field, Label, Progress, ScrollArea, Spinner, TextField } from '@lumacast/ui';
import { NDI_MAX_RECEIVERS, type NdiSource } from '@lumacast/stream-model';
import { presentationProgressLabel } from '../action-notifications';
import type { AddSourceType } from '../docks/sources-dock-model';
import { ApplicationAudioList, CameraAudioSettings, CaptureSettings, CaptureTiles, InputDeviceList, PictureTiles, inputDeviceKey } from '../dialogs/pickers';
import { takeCameraStill, type InputDeviceOption } from '../features/capture';
import { takeNdiStill } from '../output/ndi-still';
import { createSource } from '../shared/source-factory';
import { friendlyError } from '../shared/friendly-error';
import { createStillQueue } from '../shared/stills';
import { useStills } from './use-stills';
import { useWorkbenchContext } from './workbench-context';

const ndiStills = createStillQueue(NDI_MAX_RECEIVERS.lowest);
const cameraStills = createStillQueue(1);
const NO_CAMERAS: InputDeviceOption[] = [];
const NO_SENDERS: NdiSource[] = [];
const ndiSenderKey = (sender: NdiSource) => `${sender.name}:${sender.urlAddress ?? ''}`;

interface PaneProps<Type extends AddSourceType = AddSourceType> {
  type: Type;
  /** The project's own sources of this type, shown above the new ones. */
  existing: ReactNode;
}

function Pane({ existing, title, action, footer, children }: { existing: ReactNode; title: string; action?: ReactNode; footer?: ReactNode; children: ReactNode }) {
  const titleId = useId();
  return <>
    <ScrollArea className="sources-add-modal__source-scroll" aria-label="Sources" viewportProps={{ tabIndex: 0 }}>
      {existing}
      <section className="sources-add-modal__pane-section" aria-labelledby={titleId}>
        <div className="flex min-h-row-md items-center justify-between gap-2">
          <Label.sm id={titleId} tone="muted" weight="strong">{title}</Label.sm>
          {action}
        </div>
        {children}
      </section>
    </ScrollArea>
    {footer}
  </>;
}

/**
 * Lists what can be added as soon as the studio is free, and ends that when the pane goes away. `listed` is false
 * until the first attempt, so a pane never claims to have found nothing before it looked.
 */
function useListing(list: () => Promise<unknown>, end: () => void) {
  const { working } = useWorkbenchContext();
  const [listed, setListed] = useState(false);
  const latest = useRef({ list, end });
  latest.current = { list, end };
  const refresh = useCallback(() => { setListed(true); return latest.current.list(); }, []);
  useEffect(() => { if (!working && !listed) void refresh(); }, [working, listed, refresh]);
  useEffect(() => () => latest.current.end(), []);
  return { looking: working || !listed, refresh };
}

function Looking({ label }: { label: string }) {
  return <div className="flex min-h-row-lg items-center gap-2 text-secondary"><Spinner size="md" label={label} /><Label.sm tone="muted">{label}</Label.sm></div>;
}

function RefreshButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return <Button size="sm" disabled={disabled} onClick={onClick}>Refresh</Button>;
}

function CapturePane({ type, existing }: PaneProps<'screen' | 'window' | 'audio'>) {
  const { working, features: { capture } } = useWorkbenchContext();
  const { looking, refresh } = useListing(() => capture.openCapturePicker(type), capture.resetPicker);
  const options = capture.captureKind === type && capture.captureTargetSourceId === null ? capture.captureOptions : null;
  return <Pane existing={existing} title="Available" action={<RefreshButton disabled={looking} onClick={() => void refresh()} />}
    footer={options && <CaptureSettings kind={type} capture={capture} working={working} />}>
    {options ? <CaptureTiles kind={type} capture={capture} options={options} working={working} />
      : looking && <Looking label={type === 'window' ? 'Looking for windows…' : 'Looking for displays…'} />}
  </Pane>;
}

function InputDevicePane({ type, existing }: PaneProps<'camera' | 'microphone'>) {
  const { working, features: { capture } } = useWorkbenchContext();
  const { looking, refresh } = useListing(() => capture.openInputDevicePicker(type), () => capture.setInputDevicePicker(null));
  const ready = capture.inputDevicePicker === type;
  const { stills, during, renewAfter } = useStills(cameraStills, ready && type === 'camera' ? capture.inputDeviceOptions.camera : NO_CAMERAS, inputDeviceKey,
    (camera, signal) => takeCameraStill(camera, capture.runtimes.current.values(), signal));
  return <Pane existing={existing} title="Available" action={<RefreshButton disabled={looking} onClick={() => renewAfter(refresh)} />}
    footer={ready && type === 'camera' && <CameraAudioSettings capture={capture} working={working} />}>
    {ready ? <InputDeviceList devices={capture.inputDeviceOptions[type]} stills={type === 'camera' ? stills : undefined} working={working}
      onChoose={(device) => during(() => capture.chooseInputDevice(device))} />
      : looking && <Looking label={type === 'camera' ? 'Looking for cameras…' : 'Looking for microphones…'} />}
  </Pane>;
}

function ApplicationAudioPane({ existing }: PaneProps<'application-audio'>) {
  const { working, features: { capture } } = useWorkbenchContext();
  const { looking, refresh } = useListing(() => capture.openApplicationAudioPicker(), () => capture.setApplicationAudioOptions(null));
  return <Pane existing={existing} title="Available" action={<RefreshButton disabled={looking} onClick={() => void refresh()} />}>
    {capture.applicationAudioOptions
      ? <ApplicationAudioList options={capture.applicationAudioOptions} working={working} onChoose={(application) => void capture.chooseAudioApplication(application)} />
      : looking && <Looking label="Looking for applications…" />}
  </Pane>;
}

function NdiPane({ existing }: PaneProps<'ndi'>) {
  const { api, features: { sources }, runtime: { project } } = useWorkbenchContext();
  const [found, setFound] = useState<NdiSource[] | null>(null);
  const [looking, setLooking] = useState(true);
  const [error, setError] = useState('');
  const request = useRef(0);
  const ndi = api.ndi;
  const discover = useCallback(async () => {
    if (!ndi) return;
    const current = ++request.current;
    setLooking(true);
    setError('');
    try {
      const senders = await ndi.discover();
      if (current === request.current) setFound(senders);
    } catch (reason) {
      if (current === request.current) setError(friendlyError(reason));
    } finally {
      if (current === request.current) setLooking(false);
    }
  }, [ndi]);
  useEffect(() => {
    const requests = request;
    void discover();
    return () => { requests.current += 1; };
  }, [discover]);
  const { stills, renewAfter } = useStills(ndiStills, found ?? NO_SENDERS, ndiSenderKey, async (sender, signal) => ndi ? takeNdiStill(ndi, sender, signal) : null);
  if (!ndi) return <Pane existing={existing} title="Available"><Body.sm tone="secondary">NDI is unavailable in this build.</Body.sm></Pane>;
  const add = (sender: NdiSource) => sources.addToActiveScene(createSource('ndi', project.output, sender.name.slice(0, 120),
    { ndiSourceName: sender.name, ndiUrlAddress: sender.urlAddress, captureAudioEnabled: true }));
  return <Pane existing={existing} title="Available" action={<RefreshButton disabled={looking} onClick={() => renewAfter(discover)} />}>
    {found && found.length > 0 && <PictureTiles choices={found.map((sender) => {
      const id = ndiSenderKey(sender);
      return { id, name: sender.name, picture: stills.get(id), onChoose: () => add(sender) };
    })} />}
    {error ? <Body.sm role="alert" tone="error">{error}</Body.sm>
      : looking && !found?.length ? <Looking label="Looking for NDI senders…" />
        : found?.length === 0 && <Body.sm tone="secondary">No NDI senders were found on this network.</Body.sm>}
  </Pane>;
}

const FILE_BUTTONS = {
  image: 'Choose image…', slideshow: 'Choose images…', presentation: 'Choose presentation…', video: 'Choose video…', 'audio-file': 'Choose audio file…',
} as const;

function FilePane({ type, existing }: PaneProps<keyof typeof FILE_BUTTONS>) {
  const { working, features: { sources } } = useWorkbenchContext();
  const choose = () => {
    if (type === 'slideshow') return sources.addSlideshow();
    if (type === 'presentation') return sources.addPresentation();
    return sources.addMedia(type === 'audio-file' ? 'audio' : type);
  };
  const progress = sources.presentationProgress;
  return <Pane existing={existing} title="New">
    {type === 'presentation' && progress
      ? <div className="flex flex-col gap-2" role="status">
        <Label.sm tone="secondary">{presentationProgressLabel(progress)}</Label.sm>
        <Progress label="Importing presentation" value={progress.total > 0 ? progress.done : null} max={progress.total} />
      </div>
      : <Button className="self-start" size="md" disabled={working} onClick={() => void choose()}>{FILE_BUTTONS[type]}</Button>}
  </Pane>;
}

/** A source that is only a web address. */
function LinkPane({ type, existing }: PaneProps<'browser' | 'online-video'>) {
  const { features: { sources } } = useWorkbenchContext();
  const [url, setUrl] = useState('');
  const urlId = useId();
  useEffect(() => { document.getElementById(urlId)?.focus(); }, [urlId]);
  return <Pane existing={existing} title="New">
    <form className="flex items-end gap-2" onSubmit={(event) => { event.preventDefault(); (type === 'browser' ? sources.addBrowserSource : sources.addOnlineVideo)(url); }}>
      <Field id={urlId} className="min-w-0 flex-1">
        <Field.Label>{type === 'browser' ? 'URL' : 'Video link'}</Field.Label>
        {type === 'browser'
          ? <TextField type="url" placeholder="https://example.com" value={url} onValueChange={setUrl} />
          : <TextField placeholder="https://www.youtube.com/watch?v=…" value={url} onValueChange={setUrl} />}
      </Field>
      <Button size="md" variant="primary" type="submit" disabled={!url.trim()}>Add source</Button>
    </form>
    {type === 'online-video' && <Label.sm tone="muted">Videos and live streams from YouTube, Instagram, TikTok, Facebook, Vimeo and Twitch, or a direct link to a video.</Label.sm>}
  </Pane>;
}

/** The right side of the Add Source dialog for one source type: what the project has, then what can be added. */
export function AddSourcePane({ type, existing }: PaneProps) {
  switch (type) {
    case 'screen': case 'window': case 'audio': return <CapturePane key={type} type={type} existing={existing} />;
    case 'camera': case 'microphone': return <InputDevicePane key={type} type={type} existing={existing} />;
    case 'application-audio': return <ApplicationAudioPane type={type} existing={existing} />;
    case 'ndi': return <NdiPane type={type} existing={existing} />;
    case 'browser': case 'online-video': return <LinkPane key={type} type={type} existing={existing} />;
    default: return <FilePane type={type} existing={existing} />;
  }
}
