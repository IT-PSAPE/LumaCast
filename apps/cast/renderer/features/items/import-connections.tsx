import { FilmStrip, Image, Lightning, MonitorPlay, MusicNotes, Palette, Presentation, Sparkle, SpeakerHigh, Stack, type Icon } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import type { Id } from '@lumacast/kernel';
import type { BundleConnectionKind, BundleContentKind, BundleImportConnection } from '@lumacast/protocol';
import { Button, DropdownMenu } from '@lumacast/ui';
import { useAskAssistant } from '../../contexts/ask-assistant-context';
import { useProjectContent } from '../../contexts/use-project-content';
import { joinNames } from './bundle-import';

export const CONTENT_KIND_LABELS: Record<BundleContentKind, string> = {
  presentation: 'Presentation',
  lyric: 'Lyrics',
  theme: 'Theme',
  overlay: 'Overlay',
  stage: 'Stage',
  automation: 'Automation',
};

const CONTENT_KIND_ICONS: Record<BundleContentKind, Icon> = {
  presentation: Presentation,
  lyric: MusicNotes,
  theme: Palette,
  overlay: Stack,
  stage: MonitorPlay,
  automation: Lightning,
};

export function ContentKindIcon({ kind }: { kind: BundleContentKind }) {
  const Glyph = CONTENT_KIND_ICONS[kind];
  return <Glyph aria-hidden="true" className="size-icon-md shrink-0 text-tertiary" />;
}

function connectionLabel(connection: Pick<BundleImportConnection, 'kind' | 'mediaType'>): string {
  if (connection.kind !== 'media') return CONTENT_KIND_LABELS[connection.kind];
  return connection.mediaType === 'video' ? 'Video' : connection.mediaType === 'audio' ? 'Audio' : 'Image';
}

function ConnectionIcon({ connection }: { connection: Pick<BundleImportConnection, 'kind' | 'mediaType'> }) {
  if (connection.kind !== 'media') return <ContentKindIcon kind={connection.kind} />;
  const Glyph = connection.mediaType === 'video' ? FilmStrip : connection.mediaType === 'audio' ? SpeakerHigh : Image;
  return <Glyph aria-hidden="true" className="size-icon-md shrink-0 text-tertiary" />;
}

/** "Overlay in Welcome and Message". */
export function describeConnection(connection: Pick<BundleImportConnection, 'kind' | 'mediaType' | 'usedIn'>): string {
  const label = connectionLabel(connection);
  return connection.usedIn.length > 0 ? `${label} in ${joinNames(connection.usedIn)}` : label;
}

/** "6 things need connecting". */
export function connectingTitle(count: number): string {
  return count === 1 ? '1 thing needs connecting' : `${count} things need connecting`;
}

/** Icon, name, a line under it, and the row's control at the end. */
export function ImportRow({ icon, name, detail, children }: { icon: ReactNode; name: string; detail: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      {icon}
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-label-md text-primary">{name || 'Untitled'}</span>
        <span className="truncate text-body-sm text-tertiary">{detail}</span>
      </div>
      <div className="flex shrink-0 items-center">{children}</div>
    </div>
  );
}

export function ConnectionRow({ connection, children }: { connection: BundleImportConnection; children: ReactNode }) {
  return (
    <ImportRow icon={<ConnectionIcon connection={connection} />} name={connection.name} detail={describeConnection(connection)}>
      {children}
    </ImportRow>
  );
}

/** "Choose overlay…": the overlays, stages or automations on this computer. */
export function TargetPicker({ kind, label, onPick }: {
  kind: Exclude<BundleConnectionKind, 'media'>;
  /** Shown once something is chosen; otherwise "Choose overlay…". */
  label?: string;
  onPick: (target: { id: Id; name: string }) => void;
}) {
  const { overlays, stages, automations } = useProjectContent();
  const candidates = (kind === 'overlay' ? overlays : kind === 'stage' ? stages : automations).map((target) => ({ id: target.id, name: target.name }));
  return (
    <DropdownMenu
      align="end"
      className="max-h-64"
      disabled={candidates.length === 0}
      trigger={<Button size="sm">{label ?? `Choose ${kind}…`}</Button>}
      entries={candidates.map((target) => ({ id: target.id, label: target.name || 'Untitled', onSelect: () => onPick(target) }))}
    />
  );
}

/** Opens the assistant with the list in its message box, ready to send. */
export function AskAssistantButton({ connections }: { connections: readonly BundleImportConnection[] }) {
  const ask = useAskAssistant();
  if (!ask) return null;
  const askAssistant = ask;
  function handleClick() {
    const lines = connections.map((connection) => `- ${connection.name}: ${describeConnection(connection)}`);
    askAssistant(`Help me connect what this import left unconnected:\n${lines.join('\n')}`);
  }
  return (
    <Button size="sm" onClick={handleClick}>
      <Sparkle aria-hidden="true" className="size-icon-sm" />
      Ask Assistant
    </Button>
  );
}
