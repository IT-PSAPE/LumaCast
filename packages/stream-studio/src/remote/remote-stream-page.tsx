import { useCallback, useState, type ReactNode } from 'react';
import { Eye, EyeSlash, FilmSlate, SquareSplitHorizontal } from '@phosphor-icons/react';
import { Button, ColorField, EmptyState, Field, Label, ListRow, NumberField, Panel, ScrollArea, Select, Separator, Spinner, Tabs, Toolbar, cn, useToast } from '@lumacast/ui';
import type { RemoteStudioCommand, RemoteStudioScene, RemoteStudioState, SourceKind } from '@lumacast/stream-model';
import { transitionOptions } from '../application/program-controls';
import { SceneStatusBadges, sceneTileLabel, type SceneTileStatus } from '../library/scene-tile';
import { sourceIcon } from '../source/source-ui';
import { stopToolbarRovingForIndependentControl } from '../shared/toolbar-keyboard';
import { RemoteChannels } from './remote-channels';
import { RemoteMixer } from './remote-mixer';
import { RemoteMonitor, type SubscribeToRemoteFrames } from './remote-monitor';
import type { RemoteCommandResult } from './remote-studio-commands';
import { useRemoteValue } from './use-remote-value';

type SendCommand = (command: RemoteStudioCommand) => void;

export interface RemoteStreamPageProps {
  /** Null until the host's studio is running. */
  state: RemoteStudioState | null;
  subscribeToFrames: SubscribeToRemoteFrames;
  /** Why this operator can only watch, or null when they control Stream. */
  lockedReason: string | null;
  /** Shows `lockedReason` above the controls it disables. */
  lockNotice?: ReactNode;
  /** Host clock minus this machine's clock. */
  clockOffsetMs?: number;
  send: (command: RemoteStudioCommand) => Promise<RemoteCommandResult>;
}

/**
 * The Stream page for a machine that is not running the studio. Everything it shows came from the host and everything
 * it does is a command to the host, so it never opens a device, a project or the Stream runtime here.
 */
export function RemoteStreamPage({ state, subscribeToFrames, lockedReason, lockNotice, clockOffsetMs = 0, send }: RemoteStreamPageProps) {
  const { toast } = useToast();
  const command = useCallback((next: RemoteStudioCommand) => {
    // One notification that is replaced: a refused drag would otherwise stack them.
    const report = (description: string) => toast({ id: 'remote-stream', description, tone: 'error', duration: 6000 });
    void send(next).then((result) => { if (!result.ok) report(result.reason); }, () => report('The host did not answer'));
  }, [send, toast]);

  if (!state) {
    return (
      <EmptyState.Root fill>
        <EmptyState.Icon><Spinner size="lg" /></EmptyState.Icon>
        <EmptyState.Title role="status">Opening Stream on the host</EmptyState.Title>
        {lockedReason && <EmptyState.Description>{lockedReason}</EmptyState.Description>}
      </EmptyState.Root>
    );
  }
  const locked = lockedReason !== null;
  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(12rem,1fr)_minmax(0,3fr)_minmax(15rem,1fr)]">
      <SceneList state={state} locked={locked} onCommand={command} />
      <Monitors state={state} locked={locked} lockNotice={lockNotice} subscribeToFrames={subscribeToFrames} onCommand={command} />
      <Controls state={state} locked={locked} clockOffsetMs={clockOffsetMs} onCommand={command} />
    </div>
  );
}

function SceneList({ state, locked, onCommand }: { state: RemoteStudioState; locked: boolean; onCommand: SendCommand }) {
  const { scenes, studioMode, previewSceneId, programSceneId } = state;
  const statusesOf = ({ id }: RemoteStudioScene): SceneTileStatus[] => [
    ...(id === programSceneId ? ['program' as const] : []),
    ...(studioMode && id === previewSceneId ? ['preview' as const] : []),
  ];
  return (
    <Panel divider="end">
      <Panel.Header><Panel.HeaderContent>Scenes</Panel.HeaderContent></Panel.Header>
      <Panel.Body>
        <ScrollArea className="size-full" viewportClassName="p-2" aria-label="Scenes">
          <div className="flex flex-col gap-1">
            {scenes.map((scene) => (
              <ListRow key={scene.id} as="button" selected={scene.id === (studioMode ? previewSceneId : programSceneId)} disabled={locked} title={scene.name}
                aria-label={sceneTileLabel(scene.name, statusesOf(scene))}
                onClick={() => onCommand({ type: 'chooseScene', sceneId: scene.id })}
                // Without Preview the first click has already put the scene on air.
                surfaceProps={studioMode ? { onDoubleClick: () => { if (!locked) onCommand({ type: 'transition', sceneId: scene.id }); } } : undefined}>
                <ListRow.Content><Label.sm>{scene.name}</Label.sm></ListRow.Content>
                <ListRow.Trailing><SceneStatusBadges statuses={statusesOf(scene)} /></ListRow.Trailing>
              </ListRow>
            ))}
          </div>
        </ScrollArea>
      </Panel.Body>
    </Panel>
  );
}

function Monitors({ state, locked, lockNotice, subscribeToFrames, onCommand }: {
  state: RemoteStudioState; locked: boolean; lockNotice: ReactNode; subscribeToFrames: SubscribeToRemoteFrames; onCommand: SendCommand;
}) {
  const { studioMode, transition, previewSceneId, programSceneId, scenes } = state;
  const nameOf = (id: string) => scenes.find((scene) => scene.id === id)?.name ?? '';
  return (
    <Panel>
      <Panel.Header>
        <Panel.HeaderContent>{nameOf(studioMode ? previewSceneId : programSceneId) || 'Stream'}</Panel.HeaderContent>
        <Panel.HeaderActions className="gap-2">
          <Button size="md" className="shrink-0" pressed={studioMode} disabled={locked || transition.active} onClick={() => onCommand({ type: 'setStudioMode', enabled: !studioMode })}>
            <SquareSplitHorizontal className="size-icon-md" aria-hidden="true" />
            Studio mode
          </Button>
        </Panel.HeaderActions>
      </Panel.Header>
      <Panel.Body className="flex flex-col">
        <div className={cn('flex min-h-0 flex-1 items-center gap-3 overflow-auto p-4', !studioMode && 'mx-auto w-full max-w-5xl')}>
          {studioMode && <RemoteMonitor view="preview" sceneName={nameOf(previewSceneId)} subscribeToFrames={subscribeToFrames} />}
          <RemoteMonitor view="program" sceneName={nameOf(programSceneId)} subscribeToFrames={subscribeToFrames} />
        </div>
        <Separator />
        {locked && lockNotice}
        <TransitionBar state={state} locked={locked} onCommand={onCommand} />
      </Panel.Body>
    </Panel>
  );
}

function TransitionBar({ state, locked, onCommand }: { state: RemoteStudioState; locked: boolean; onCommand: SendCommand }) {
  const { studioMode, canTransition, previewSceneId, transition } = state;
  const { type, color, durationMs } = transition;
  const change = (patch: Partial<{ transitionType: string; color: string; durationMs: number }>) => (
    onCommand({ type: 'setTransition', transitionType: type, color, durationMs, ...patch })
  );
  const [shownColor, setColor] = useRemoteValue(color, (next) => change({ color: next }));
  return (
    <Toolbar size="sm" label="Program controls" className="shrink-0">
      <Toolbar.Group label="Transition" className="shrink-0">
        <div role="presentation" onKeyDown={stopToolbarRovingForIndependentControl}>
          <Field labelPlacement="hidden">
            <Field.Label>Scene transition</Field.Label>
            <Select size="sm" className="w-28" disabled={locked} value={type} onValueChange={(next) => change({ transitionType: next })}>
              {transition.types.map((value) => (
                <Select.Option key={value} value={value}>{transitionOptions.find((option) => option.value === value)?.label ?? value}</Select.Option>
              ))}
            </Select>
          </Field>
        </div>
        {type === 'FadeToColor' && (
          <div role="presentation" onKeyDown={stopToolbarRovingForIndependentControl}>
            <Field labelPlacement="hidden">
              <Field.Label>Transition color</Field.Label>
              <ColorField size="sm" className="w-28" allowAlpha={false} disabled={locked} value={shownColor} onValueChange={setColor} />
            </Field>
          </div>
        )}
        <Field labelPlacement="hidden">
          <Field.Label>Transition duration in milliseconds</Field.Label>
          <NumberField size="sm" className="w-24" min={50} max={5000} step={50} disabled={locked} value={durationMs} onValueChange={(next) => change({ durationMs: next })}>
            <span className="pointer-events-none shrink-0 select-none text-right text-tertiary">ms</span>
          </NumberField>
        </Field>
        {studioMode && (
          <Toolbar.Button variant="primary" size="md" aria-label="Transition scene" disabled={locked || !canTransition || transition.active}
            onClick={() => onCommand({ type: 'transition', sceneId: previewSceneId })}>
            Transition <FilmSlate className="size-icon-md" />
          </Toolbar.Button>
        )}
      </Toolbar.Group>
    </Toolbar>
  );
}

function Controls({ state, locked, clockOffsetMs, onCommand }: { state: RemoteStudioState; locked: boolean; clockOffsetMs: number; onCommand: SendCommand }) {
  const [tab, setTab] = useState('mixer');
  const scene = state.scenes.find(({ id }) => id === (state.studioMode ? state.previewSceneId : state.programSceneId));
  return (
    <Panel divider="start">
      <Tabs value={tab} onValueChange={setTab} className="contents">
        <div className="flex h-toolbar-sm shrink-0 items-center border-b border-primary px-1">
          <Tabs.List aria-label="Mixer, channels and sources" divided={false} className="w-auto min-w-0 shrink [&>*]:shrink-0">
            <Tabs.Tab value="mixer">Mixer</Tabs.Tab>
            <Tabs.Tab value="channel">Channel</Tabs.Tab>
            <Tabs.Tab value="sources">Sources</Tabs.Tab>
          </Tabs.List>
        </div>
        <Panel.Body>
          <ScrollArea className="size-full">
            {tab === 'mixer' && <RemoteMixer inputs={state.mixer} locked={locked} onCommand={onCommand} />}
            {tab === 'channel' && <RemoteChannels channels={state.channels} locked={locked} clockOffsetMs={clockOffsetMs} onCommand={onCommand} />}
            {tab === 'sources' && <SceneSources scene={scene} locked={locked} onCommand={onCommand} />}
          </ScrollArea>
        </Panel.Body>
      </Tabs>
    </Panel>
  );
}

function SceneSources({ scene, locked, onCommand }: { scene: RemoteStudioScene | undefined; locked: boolean; onCommand: SendCommand }) {
  if (!scene || scene.sources.length === 0) return <EmptyState.Root fill><EmptyState.Title>No sources in this scene</EmptyState.Title></EmptyState.Root>;
  return (
    <ul className="flex flex-col gap-2 p-3" aria-label={`Sources in ${scene.name}`}>
      {scene.sources.map(({ id, name, kind, visible, depth }) => (
        <li key={id} className="flex min-w-0 items-center gap-2" style={{ paddingInlineStart: `calc(var(--space-4) * ${Math.min(depth, 6)})` }}>
          <span aria-hidden="true" className="shrink-0 text-tertiary">{sourceIcon(kind as SourceKind)}</span>
          <Label.sm tone={visible ? 'primary' : 'muted'} className="flex-1" title={name}>{name}</Label.sm>
          <Button.Icon size="md" label={visible ? `Hide ${name}` : `Show ${name}`} disabled={locked}
            onClick={() => onCommand({ type: 'setSourceVisible', sceneId: scene.id, sourceId: id, visible: !visible })}>
            {visible ? <Eye /> : <EyeSlash />}
          </Button.Icon>
        </li>
      ))}
    </ul>
  );
}
