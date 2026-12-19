import type { Id } from '@lumacast/kernel';
import type { MediaAsset } from '@lumacast/composition';
import type { Cue, TriggerBinding } from '@lumacast/automation';
import { useProjectContent } from '@renderer/contexts/use-project-content';
import { useAutomation } from './automation-context';
import { CueIcon, AutomationIcon } from './cue-icons';

export function SlideBindingsBadge({ slideId }: { slideId: Id }) {
  const {
    state: { cues, automations },
    actions: { getBindingsForSourceTriggers },
  } = useAutomation();
  const { mediaAssets } = useProjectContent();

  const bindings = getBindingsForSourceTriggers(['slide.activate', 'slide.take', 'slide.exit'], slideId);
  if (bindings.length === 0) return null;

  const cueById = new Map(cues.map((cue) => [cue.id, cue]));
  const automationIds = new Set(automations.map((automation) => automation.id));

  return (
    <span className="inline-flex items-center gap-1.5 rounded-hairline bg-primary p-1 shadow-sm">
      {bindings.map((binding) => (
        <SlideBindingBadgeIcon
          key={binding.id}
          binding={binding}
          cue={cueById.get(binding.targetId)}
          automationExists={automationIds.has(binding.targetId)}
          mediaAssets={mediaAssets}
        />
      ))}
    </span>
  );
}

function SlideBindingBadgeIcon({ binding, cue, automationExists, mediaAssets }: {
  binding: TriggerBinding;
  cue: Cue | undefined;
  automationExists: boolean;
  mediaAssets: Pick<MediaAsset, 'id' | 'type'>[];
}) {
  if (binding.targetType === 'automation') {
    return automationExists ? <AutomationIcon className="size-icon-md text-secondary" /> : null;
  }
  if (!cue) return null;
  return <CueIcon cue={cue} mediaAssets={mediaAssets} className="size-icon-md text-secondary" />;
}
