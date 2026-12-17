import type { ComponentProps } from 'react';
import { FlowArrow, HourglassMedium, Lightning, Signpost, TreeStructure } from '@phosphor-icons/react';
import { cn } from '@lumacast/ui';
import { useProjectContent } from '@renderer/contexts/use-project-content';
import { CueIcon } from '../../features/automation';
import type { DraftStep } from './automation-draft';

type IconProps = Omit<ComponentProps<typeof Lightning>, 'ref'>;

export const TriggerIcon = (props: IconProps) => <Lightning {...props} />;
export const WaitIcon = (props: IconProps) => <HourglassMedium {...props} />;
/** Turned to branch downwards, the way the flow runs. */
export const ParallelIcon = ({ className, ...props }: IconProps) => <TreeStructure {...props} className={cn('rotate-90', className)} />;
export const BranchIcon = (props: IconProps) => <FlowArrow {...props} />;
/** Any cue. One that exists has the icon of what it does. */
export const AnyCueIcon = BranchIcon;
export const DecisionIcon = (props: IconProps) => <Signpost {...props} />;

/** The icon the canvas, the outline and the property panel all use for a step. */
export function StepIcon({ step, ...props }: IconProps & { step: DraftStep }) {
  const { mediaAssets } = useProjectContent();
  switch (step.kind) {
    case 'cue': return <CueIcon cue={{ kind: step.cueKind, payload: step.payload }} mediaAssets={mediaAssets} {...props} />;
    case 'wait': return <WaitIcon {...props} />;
    case 'parallel': return <ParallelIcon {...props} />;
    case 'decision': return <DecisionIcon {...props} />;
  }
}
