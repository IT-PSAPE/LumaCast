import { Label, Panel, ScrollArea, Tabs, TextBlock } from '@lumacast/ui';
import { outputSize, type Photo } from '@lumacast/photo-model';
import { plural } from '../../shared/text';
import { useSession } from '../state/context';
import { useFlux, type Tool } from '../state/store';
import { activePhoto, activeRecipe } from '../state/view';
import { AdjustPanel } from './AdjustPanel';
import { CropPanel } from './CropPanel';
import { Histogram } from './Histogram';
import { MasksPanel } from './MasksPanel';
import { RetouchPanel } from './RetouchPanel';

const TOOLS: readonly [Tool, string][] = [
  ['adjust', 'Adjust'],
  ['crop', 'Crop'],
  ['retouch', 'Retouch'],
  ['masks', 'Masks'],
];

export function Inspector() {
  const session = useSession();
  const tool = useFlux((state) => state.tool);
  const photo = useFlux(activePhoto);
  return (
    <Panel aria-label="Property panel">
      <Histogram />
      <Facts />
      <Tabs value={tool} onValueChange={(value) => session.setTool(value as Tool)} className="min-h-0 flex-1">
        <Tabs.List aria-label="Tools" className="shrink-0 *:flex-1">
          {TOOLS.map(([id, label]) => (
            <Tabs.Tab key={id} value={id}>
              {label}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        {photo ? (
          <>
            <Tabs.Panel value="adjust" className="flex min-h-0 flex-1">
              <ScrollArea className="flex-1">
                <AdjustPanel />
              </ScrollArea>
            </Tabs.Panel>
            <Tabs.Panel value="crop" className="flex min-h-0 flex-1">
              <ScrollArea className="flex-1">
                <CropPanel />
              </ScrollArea>
            </Tabs.Panel>
            <Tabs.Panel value="retouch" className="flex min-h-0 flex-1">
              <ScrollArea className="flex-1">
                <RetouchPanel />
              </ScrollArea>
            </Tabs.Panel>
            <Tabs.Panel value="masks" className="flex min-h-0 flex-1">
              <ScrollArea className="flex-1">
                <MasksPanel />
              </ScrollArea>
            </Tabs.Panel>
          </>
        ) : null}
      </Tabs>
    </Panel>
  );
}

/** What the camera was set to and the size with the crop, or how many photos a change will reach. */
function Facts() {
  const photo = useFlux(activePhoto);
  const recipe = useFlux(activeRecipe);
  const size = photo && recipe && outputSize(photo, recipe);
  // Repairs and masks are for the open photo only.
  const several = useFlux((state) => (state.tool === 'retouch' || state.tool === 'masks' ? 1 : state.selected.length));
  return (
    <div className="flex h-7 shrink-0 items-center gap-3 px-3">
      {several > 1 ? (
        <Label.sm tone="primary" weight="strong">
          {plural(several)}
        </Label.sm>
      ) : (
        photo &&
        size && (
          <>
            {exposure(photo).map((fact) => (
              <TextBlock key={fact} className="truncate text-caption tabular-nums text-tertiary">
                {fact}
              </TextBlock>
            ))}
            <TextBlock className="ml-auto shrink-0 text-caption tabular-nums text-tertiary">
              {size.width} × {size.height}
            </TextBlock>
          </>
        )
      )}
    </div>
  );
}

function exposure({ metadata = {} }: Photo): string[] {
  return [metadata.Shutter, metadata.Aperture, metadata.ISO && `ISO ${metadata.ISO}`, metadata['Focal length']].filter(
    (fact) => fact !== undefined && fact !== '',
  ) as string[];
}
