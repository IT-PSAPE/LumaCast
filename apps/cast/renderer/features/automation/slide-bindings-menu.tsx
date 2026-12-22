import type { Id } from '@lumacast/kernel';
import type { MediaAsset, Overlay, Stage } from '@lumacast/composition';
import type { Cue, Automation, TriggerBinding } from '@lumacast/automation';
import { describeCue } from '@lumacast/automation';
import { ContextMenu } from '@lumacast/ui';
import { useOverlayEditor, useStageEditor } from '@renderer/contexts/asset-editor/asset-editor-context';
import { useProjectContent } from '@renderer/contexts/use-project-content';
import { useWorkbench } from '@renderer/contexts/workbench-context';
import { useAutomation } from './automation-context';
import { CueIcon, AutomationIcon } from './cue-icons';

export function SlideBindingsMenu({ slideId }: { slideId: Id }) {
  const {
    state: { cues, automations },
    actions: { deleteBinding, getBindingsForSourceTriggers, setCurrentAutomationId },
  } = useAutomation();
  const { overlays, mediaAssets, stages } = useProjectContent();
  const { setCurrentOverlayId } = useOverlayEditor();
  const { setCurrentStageId } = useStageEditor();
  const { actions: { setWorkbenchMode } } = useWorkbench();

  const bindings = getBindingsForSourceTriggers(['slide.activate', 'slide.take', 'slide.exit'], slideId);
  if (bindings.length === 0) return null;

  const cueById = new Map(cues.map((cue) => [cue.id, cue]));
  const automationById = new Map(automations.map((automation) => [automation.id, automation]));

  function editTarget(binding: TriggerBinding, cue: Cue | undefined) {
    if (binding.targetType === 'automation') {
      setCurrentAutomationId(binding.targetId);
      setWorkbenchMode('automation-editor');
      return;
    }
    if (!cue) return;
    if (cue.kind === 'stage.set') {
      const stageId = (cue.payload as { stageId?: Id }).stageId;
      if (stageId) {
        setCurrentStageId(stageId);
        setWorkbenchMode('stage-editor');
      }
      return;
    }
    if (cue.kind === 'overlay.activate' || cue.kind === 'overlay.clear') {
      const overlayId = (cue.payload as { overlayId?: Id }).overlayId;
      if (overlayId) {
        setCurrentOverlayId(overlayId);
        setWorkbenchMode('overlay-editor');
      }
    }
  }

  return (
    <>
      {bindings.map((binding) => (
        <SlideBindingMenuItem
          key={binding.id}
          binding={binding}
          cue={cueById.get(binding.targetId)}
          automation={automationById.get(binding.targetId)}
          overlays={overlays}
          stages={stages}
          mediaAssets={mediaAssets}
          automations={automations}
          onEdit={editTarget}
          onRemove={deleteBinding}
        />
      ))}
    </>
  );
}

function SlideBindingMenuItem(props: {
  binding: TriggerBinding;
  cue: Cue | undefined;
  automation: Automation | undefined;
  overlays: Overlay[];
  stages: Stage[];
  mediaAssets: MediaAsset[];
  automations: Automation[];
  onEdit: (binding: TriggerBinding, cue: Cue | undefined) => void;
  onRemove: (bindingId: Id) => Promise<void>;
}) {
  if (props.binding.targetType === 'automation') return <AutomationBindingMenuItem {...props} />;
  return <CueBindingMenuItem {...props} />;
}

function AutomationBindingMenuItem({ binding, cue, automation, onEdit, onRemove }: Parameters<typeof SlideBindingMenuItem>[0]) {
  return (
    <ContextMenu.Submenu
      label={(
        <span className="inline-flex min-w-0 items-center gap-2">
          <AutomationIcon className="size-icon-md shrink-0 text-tertiary" />
          <span className="min-w-0 truncate">
            {automation?.name ?? 'Unknown automation'}
            {binding.triggerType === 'slide.take' ? ' · take' : ''}
            {binding.triggerType === 'slide.exit' ? ' · exit' : ''}
          </span>
        </span>
      )}
    >
      <ContextMenu.Item disabled={!automation} onSelect={() => onEdit(binding, cue)}>Edit</ContextMenu.Item>
      <ContextMenu.Separator />
      <ContextMenu.Item variant="destructive" onSelect={() => { void onRemove(binding.id).catch(() => undefined); }}>Remove</ContextMenu.Item>
    </ContextMenu.Submenu>
  );
}

function CueBindingMenuItem({ binding, cue, overlays, stages, mediaAssets, automations, onEdit, onRemove }: Parameters<typeof SlideBindingMenuItem>[0]) {
  return (
    <ContextMenu.Submenu
      label={(
        <span className="inline-flex min-w-0 items-center gap-2">
          {cue && <CueIcon cue={cue} mediaAssets={mediaAssets} className="size-icon-md shrink-0 text-tertiary" />}
          <span className="min-w-0 truncate">
            {describeCue(cue, { overlays, stages, mediaAssets, automations })}
            {binding.triggerType === 'slide.take' ? ' · take' : ''}
            {binding.triggerType === 'slide.exit' ? ' · exit' : ''}
          </span>
        </span>
      )}
    >
      <ContextMenu.Item
        disabled={cue?.kind !== 'stage.set' && cue?.kind !== 'overlay.activate' && cue?.kind !== 'overlay.clear'}
        onSelect={() => onEdit(binding, cue)}
      >
        Edit
      </ContextMenu.Item>
      <ContextMenu.Separator />
      <ContextMenu.Item variant="destructive" onSelect={() => { void onRemove(binding.id).catch(() => undefined); }}>Remove</ContextMenu.Item>
    </ContextMenu.Submenu>
  );
}
