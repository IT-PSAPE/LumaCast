import { Label, Panel, ScrollArea, Tabs, TextBlock } from '@lumacast/ui';
import type { Photo } from '@lumacast/photo-model';
import { useSession } from '../state/context';
import { plural } from '../state/session';
import { useFlux, type Tool } from '../state/store';
import { activePhoto } from '../state/view';
import { AdjustPanel } from './AdjustPanel';
import { CropPanel } from './CropPanel';
import { Histogram } from './Histogram';
import { MasksPanel } from './MasksPanel';
import { RetouchPanel } from './RetouchPanel';

const TOOLS: readonly [Tool, string][] = [['adjust', 'Adjust'], ['crop', 'Crop'], ['retouch', 'Retouch'], ['masks', 'Masks']];

export function Inspector() {
  const session = useSession(), tool = useFlux((state) => state.tool), photo = useFlux(activePhoto);
  return <Panel aria-label="Property panel">
    <Histogram />
    <Facts />
    <Tabs value={tool} onValueChange={(value) => session.setTool(value as Tool)} className="min-h-0 flex-1">
      <Tabs.List aria-label="Tools" className="shrink-0 *:flex-1">{TOOLS.map(([id, label]) => <Tabs.Tab key={id} value={id}>{label}</Tabs.Tab>)}</Tabs.List>
      {photo ? <>
        <Tabs.Panel value="adjust" className="flex min-h-0 flex-1"><ScrollArea className="flex-1"><AdjustPanel /></ScrollArea></Tabs.Panel>
        <Tabs.Panel value="crop" className="flex min-h-0 flex-1"><ScrollArea className="flex-1"><CropPanel /></ScrollArea></Tabs.Panel>
        <Tabs.Panel value="retouch" className="flex min-h-0 flex-1"><ScrollArea className="flex-1"><RetouchPanel /></ScrollArea></Tabs.Panel>
        <Tabs.Panel value="masks" className="flex min-h-0 flex-1"><ScrollArea className="flex-1"><MasksPanel /></ScrollArea></Tabs.Panel>
      </> : null}
    </Tabs>
  </Panel>;
}

/** What the camera was set to, or how many photos a change will reach. */
function Facts() {
  const photo = useFlux(activePhoto);
  // Repairs and masks are for the open photo only.
  const several = useFlux((state) => (state.tool === 'retouch' || state.tool === 'masks' ? 1 : state.selected.length));
  return <div className="flex h-7 shrink-0 items-center gap-3 px-3">
    {several > 1 ? <Label.sm tone="primary" weight="strong">{plural(several)}</Label.sm>
      : photo && exposure(photo).map((fact) => <TextBlock key={fact} className="truncate text-caption tabular-nums text-tertiary">{fact}</TextBlock>)}
  </div>;
}

function exposure({ metadata = {}, width, height }: Photo): string[] {
  const facts = [metadata.Shutter, metadata.Aperture, metadata.ISO && `ISO ${metadata.ISO}`, metadata['Focal length']].filter((fact) => fact !== undefined && fact !== '') as string[];
  return facts.length ? facts : [`${width} × ${height}`];
}
