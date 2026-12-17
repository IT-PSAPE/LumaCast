import { Button, Label, Body, X } from '@lumacast/ui';
import { Section } from '@renderer/components/layout/inspector-section';
import { useSlides } from '@renderer/contexts/slide-context';
import { useAutomation } from '../../features/automation';
import { useMacroEditorScreen } from './screen-context';

export function TriggersInspector() {
  const { state: { currentMacro } } = useMacroEditorScreen();
  const { actions: { getBindingsForMacro, deleteBinding } } = useAutomation();
  const slidesContext = useSlides();
  if (!currentMacro) return null;
  const triggerBindings = getBindingsForMacro(currentMacro.id);

  return (
    <Section.Root id="triggers">
      <Section.Header>Triggered by</Section.Header>
      <Section.Body>
        {triggerBindings.length === 0 && (
          <Body.sm tone="muted">Nothing yet. Right-click a slide and choose Automation → Macros, or right-click this macro in Show and choose Run on startup.</Body.sm>
        )}
        {triggerBindings.map((binding) => {
          let label: string;
          let triggerLabel: string;
          if (binding.triggerType === 'app.startup') {
            label = 'App';
            triggerLabel = 'on Startup';
          } else {
            const sourceSlide = binding.sourceId ? slidesContext.slides.find((slide) => slide.id === binding.sourceId) ?? null : null;
            label = sourceSlide ? `Slide ${slidesContext.slides.indexOf(sourceSlide) + 1}` : 'Slide';
            triggerLabel = binding.triggerType === 'slide.exit' ? 'on Exit' : binding.triggerType === 'slide.take' ? 'on Take' : 'on Activate';
          }
          return (
            <div key={binding.id} className="flex min-h-control-md items-center gap-2 rounded-control bg-tertiary pl-3 pr-1">
              <Label.sm tone="primary" className="min-w-0 truncate">{label}</Label.sm>
              <Label.sm tone="muted" className="shrink-0">{triggerLabel}</Label.sm>
              <Button.Icon variant="ghost" size="sm" label="Remove trigger" className="ml-auto" onClick={() => { void deleteBinding(binding.id); }}>
                <X />
              </Button.Icon>
            </div>
          );
        })}
      </Section.Body>
    </Section.Root>
  );
}
