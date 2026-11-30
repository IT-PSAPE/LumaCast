// Editing for the selected cue(s): empty state, a single cue's text/timing/
// detach controls (plus the full Text/Position/Transition override editor
// once detached), or a bulk summary for several cues.
import { TextAlignCenter, TextAlignJustify, TextAlignLeft, TextAlignRight, AlignCenterVertical, AlignBottom, AlignTop, TextItalic, ArrowCounterClockwise, Trash, TextUnderline } from '@phosphor-icons/react';
import { Field, ColorField, EmptyState, Label, NumberField, Panel, Button, ScrollArea, Section, SegmentedControl, ToggleGroup, Select, Switch, Textarea } from '@lumacast/ui';
import type { TextCaseTransform, TextHorizontalAlign, TextVerticalAlign } from '@lumacast/composition';
import { resolveCueStyle } from '../../../shared/cue-model';
import { DEFAULT_CONTENT_BLACK } from '../../../shared/project';
import type {
  ChordCue,
  CueOverride,
  TextBox,
  TextStyle,
  Transition,
  TransitionKind,
} from '../../../shared/project';
import { useChordStore } from '../../store';
import { TimecodeInput } from '../../components/timecode-input';
import { useSystemFonts } from './use-system-fonts';

const TRANSITION_OPTIONS: Array<{ value: TransitionKind; label: string }> = [
  { value: 'none', label: 'None' },
  { value: 'fade', label: 'Fade' },
  { value: 'slide-up', label: 'Slide up' },
  { value: 'slide-down', label: 'Slide down' },
  { value: 'scale', label: 'Scale' },
];

const WEIGHT_OPTIONS = [
  { value: '400', label: 'Regular' },
  { value: '500', label: 'Medium' },
  { value: '700', label: 'Bold' },
];

const CASE_OPTIONS: Array<{ value: TextCaseTransform; label: string }> = [
  { value: 'none', label: 'None' },
  { value: 'uppercase', label: 'Uppercase' },
  { value: 'sentence', label: 'Sentence case' },
];

function ResetButton({ onClick }: { onClick: () => void }) {
  return (
    <Button.Icon label="Reset to theme" onClick={onClick} className="ml-auto">
      <ArrowCounterClockwise size={12} />
    </Button.Icon>
  );
}

export function CueTab() {
  const selection = useChordStore((s) => s.selection);
  const cues = useChordStore((s) => s.document.project.cues);
  const deleteCues = useChordStore((s) => s.deleteCues);
  const detachCue = useChordStore((s) => s.detachCue);
  const relinkCue = useChordStore((s) => s.relinkCue);

  const selected = cues.filter((cue) => selection.includes(cue.id));

  if (selected.length === 0) {
    return (
      <EmptyState.Root>
        <EmptyState.Title>{cues.length === 0 ? 'No lyrics yet' : 'Select a lyric on the timeline'}</EmptyState.Title>
        {cues.length === 0 ? <EmptyState.Description>Drop a lyric file or add a cue from the timeline.</EmptyState.Description> : null}
      </EmptyState.Root>
    );
  }

  if (selected.length > 1) {
    const anyLinked = selected.some((cue) => cue.override === null);
    const anyDetached = selected.some((cue) => cue.override !== null);
    return (
      <Panel.Body>
        <ScrollArea className="size-full" viewportClassName="[&>div]:flex [&>div]:flex-col [&>div]:divide-y [&>div]:divide-primary">
        <Section density="compact" className="px-3 py-3">
          <Section.Body>
            <Label.xs className="text-secondary">{selected.length} cues selected</Label.xs>
            <div className="flex gap-1.5">
              {anyLinked ? <Button onClick={() => selected.forEach((cue) => detachCue(cue.id))}>Detach</Button> : null}
              {anyDetached ? <Button onClick={() => selected.forEach((cue) => relinkCue(cue.id))}>Relink</Button> : null}
            </div>
            <Button variant="danger" onClick={() => deleteCues(selected.map((cue) => cue.id))}>
              <Trash size={14} /> Delete {selected.length} cues
            </Button>
          </Section.Body>
        </Section>
        </ScrollArea>
      </Panel.Body>
    );
  }

  return <SingleCueEditor cue={selected[0]!} />;
}

function SingleCueEditor({ cue }: { cue: ChordCue }) {
  const theme = useChordStore((s) => s.document.project.theme);
  const setCueText = useChordStore((s) => s.setCueText);
  const updateCue = useChordStore((s) => s.updateCue);
  const deleteCues = useChordStore((s) => s.deleteCues);
  const detachCue = useChordStore((s) => s.detachCue);
  const relinkCue = useChordStore((s) => s.relinkCue);
  const setCueOverride = useChordStore((s) => s.setCueOverride);
  const beginTransaction = useChordStore((s) => s.beginTransaction);
  const endTransaction = useChordStore((s) => s.endTransaction);

  const detached = cue.override !== null;
  const resolved = resolveCueStyle(theme, cue);
  const fontOptions = useSystemFonts(resolved.text.fontFamily);

  function patchOverride(patch: Partial<CueOverride>) {
    setCueOverride(cue.id, { ...cue.override, ...patch });
  }
  function patchOverrideText(patch: Partial<TextStyle>) {
    patchOverride({ text: { ...cue.override?.text, ...patch } });
  }
  function patchOverrideBox(patch: Partial<TextBox>) {
    patchOverride({ box: { ...cue.override?.box, ...patch } });
  }
  function patchOverrideTransition(patch: Partial<Transition>) {
    patchOverride({ transition: { ...cue.override?.transition, ...patch } });
  }
  function resetSection(key: 'text' | 'box' | 'transition') {
    const next = { ...cue.override };
    delete next[key];
    setCueOverride(cue.id, next);
  }

  return (
    <Panel.Body>
      <ScrollArea className="size-full" viewportClassName="[&>div]:flex [&>div]:flex-col [&>div]:divide-y [&>div]:divide-primary">
      <Section density="compact" className="px-3 py-3">
        <Section.Body>
          {/* Focus events bubble: one undo step spans a whole editing session. */}
          <div
            data-ui-focus="cue-text"
            data-cue-id={cue.id}
            onFocus={() => beginTransaction('Edit text')}
            onBlur={() => endTransaction()}
          >
            <Field labelPlacement="hidden">
              <Field.Label>Cue text</Field.Label>
              <Textarea
                value={cue.text}
                rows={2}
                autoResize
                onKeyDown={(event) => {
                if (event.key !== 'Escape' || event.defaultPrevented) return;
                // Escape leaves the text field for the cue it edits, so the
                // keyboard flow (F2 to edit, Escape to return) is a loop.
                const clip = document.querySelector<HTMLElement>(`[role="option"][data-cue-id="${CSS.escape(cue.id)}"]`);
                if (!clip) return;
                event.preventDefault();
                event.stopPropagation();
                clip.focus();
              }}
                onValueChange={(value) => setCueText(cue.id, value)}
              />
            </Field>
          </div>
          <Section.Row columns={2}>
            <TimecodeInput ms={cue.startMs} ariaLabel="Start" showLabel onCommit={(value) => value !== null && updateCue(cue.id, { startMs: value })} />
            <TimecodeInput ms={cue.endMs} allowAuto ariaLabel="End" showLabel onCommit={(value) => updateCue(cue.id, { endMs: value })} />
          </Section.Row>
          <Field labelPlacement="inline">
            <Field.Label>Detach from theme</Field.Label>
            <Switch
              checked={detached}
              onCheckedChange={(checked) => (checked ? detachCue(cue.id) : relinkCue(cue.id))}
            />
          </Field>
        </Section.Body>
      </Section>

      {detached ? (
        <>
          <Section density="compact" className="px-3 py-3">
            <Section.Header>Text<Section.Actions>{cue.override?.text ? <ResetButton onClick={() => resetSection('text')} /> : null}</Section.Actions></Section.Header>
            <Section.Body>
              <Section.Row columns={2}>
                <Field labelPlacement="hidden">
                  <Field.Label>Font family</Field.Label>
                  <Select
                    value={resolved.text.fontFamily}
                    onValueChange={(value) => patchOverrideText({ fontFamily: value })}
                  >
                    {fontOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
                  </Select>
                </Field>
                <Field labelPlacement="hidden">
                  <Field.Label>Weight</Field.Label>
                  <Select
                    value={resolved.text.weight ?? '400'}
                    onValueChange={(value) => patchOverrideText({ weight: value })}
                  >
                    {WEIGHT_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
                  </Select>
                </Field>
              </Section.Row>
              <Section.Row columns={2}>
                <Field labelPlacement="hidden">
                  <Field.Label>Font size</Field.Label>
                  <NumberField
                    value={resolved.text.fontSize}
                    min={1}
                    onValueChange={(value) => patchOverrideText({ fontSize: value })}
                  >
                    <Label.xs tone="muted" className="pointer-events-none shrink-0 select-none text-right">px</Label.xs>
                  </NumberField>
                </Field>
                <Field labelPlacement="hidden">
                  <Field.Label>Line height</Field.Label>
                  <NumberField
                    value={resolved.text.lineHeight ?? 1.2}
                    step={0.05}
                    min={0.5}
                    max={4}
                    onValueChange={(value) => patchOverrideText({ lineHeight: value })}
                  />
                </Field>
              </Section.Row>
              <Section.Row columns={2}>
                <Field labelPlacement="hidden">
                  <Field.Label>Letter spacing</Field.Label>
                  <NumberField
                    value={resolved.text.letterSpacing ?? 0}
                    step={0.5}
                    onValueChange={(value) => patchOverrideText({ letterSpacing: value })}
                  />
                </Field>
                <Field labelPlacement="hidden">
                  <Field.Label>Text colour</Field.Label>
                  <ColorField
                    value={resolved.text.color}
                    onValueChange={(value) => patchOverrideText({ color: value })}
                  />
                </Field>
              </Section.Row>
              <Section.Row columns={2}>
                <Field labelPlacement="hidden">
                  <Field.Label>Case</Field.Label>
                  <Select
                    value={resolved.text.caseTransform ?? 'none'}
                    onValueChange={(value) => patchOverrideText({ caseTransform: value })}
                  >
                    {CASE_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
                  </Select>
                </Field>
              </Section.Row>
              <div className="flex gap-1.5">
                <ToggleGroup
                  aria-label="Text style"
                  className="w-full"
                  value={[resolved.text.italic ? 'italic' : null, resolved.text.underline ? 'underline' : null].filter((v): v is string => v !== null)}
                  onValueChange={(list) => {
                    patchOverrideText({ italic: list.includes('italic'), underline: list.includes('underline') });
                  }}
                >
                  <ToggleGroup.Icon value="italic" label="Italic" fullWidth><TextItalic size={14} /></ToggleGroup.Icon>
                  <ToggleGroup.Icon value="underline" label="Underline" fullWidth><TextUnderline size={14} /></ToggleGroup.Icon>
                </ToggleGroup>
              </div>
              <div className="flex gap-1.5">
                <SegmentedControl aria-label="Horizontal alignment" fill className="w-full" value={resolved.text.alignment} onValueChange={(value) => patchOverrideText({ alignment: value as TextHorizontalAlign })}>
                  <SegmentedControl.Icon fill value="left" title="Align left" aria-label="Align left"><TextAlignLeft size={14} /></SegmentedControl.Icon>
                  <SegmentedControl.Icon fill value="center" title="Align centre" aria-label="Align centre"><TextAlignCenter size={14} /></SegmentedControl.Icon>
                  <SegmentedControl.Icon fill value="right" title="Align right" aria-label="Align right"><TextAlignRight size={14} /></SegmentedControl.Icon>
                  <SegmentedControl.Icon fill value="justify" title="Justify" aria-label="Justify"><TextAlignJustify size={14} /></SegmentedControl.Icon>
                </SegmentedControl>
                <SegmentedControl aria-label="Vertical alignment" fill className="w-full" value={resolved.text.verticalAlign ?? 'middle'} onValueChange={(value) => patchOverrideText({ verticalAlign: value as TextVerticalAlign })}>
                  <SegmentedControl.Icon fill value="top" title="Align top" aria-label="Align top"><AlignTop size={14} /></SegmentedControl.Icon>
                  <SegmentedControl.Icon fill value="middle" title="Align middle" aria-label="Align middle"><AlignCenterVertical size={14} /></SegmentedControl.Icon>
                  <SegmentedControl.Icon fill value="bottom" title="Align bottom" aria-label="Align bottom"><AlignBottom size={14} /></SegmentedControl.Icon>
                </SegmentedControl>
              </div>
              <Field labelPlacement="inline">
                <Field.Label>Auto-fit</Field.Label>
                <Switch
                  checked={resolved.text.autoFit ?? false}
                  onCheckedChange={(checked) => patchOverrideText({ autoFit: checked })}
                />
              </Field>
              {resolved.text.autoFit ? (
                <Field labelPlacement="hidden">
                  <Field.Label>Max font size</Field.Label>
                  <NumberField
                    value={resolved.text.autoFitMaxFontSize ?? resolved.text.fontSize}
                    min={1}
                    onValueChange={(value) => patchOverrideText({ autoFitMaxFontSize: value })}
                  >
                    <Label.xs tone="muted" className="pointer-events-none shrink-0 select-none text-right">px</Label.xs>
                  </NumberField>
                </Field>
              ) : null}
              <Field labelPlacement="inline">
                <Field.Label>Stroke</Field.Label>
                <Switch
                  checked={resolved.text.textStrokeEnabled ?? false}
                  onCheckedChange={(checked) => patchOverrideText({ textStrokeEnabled: checked })}
                />
              </Field>
              {resolved.text.textStrokeEnabled ? (
                <Section.Row columns={2}>
                  <Field labelPlacement="hidden">
                    <Field.Label>Stroke colour</Field.Label>
                    <ColorField
                      value={resolved.text.textStrokeColor ?? DEFAULT_CONTENT_BLACK}
                      onValueChange={(value) => patchOverrideText({ textStrokeColor: value })}
                    />
                  </Field>
                  <Field labelPlacement="hidden">
                    <Field.Label>Stroke width</Field.Label>
                    <NumberField
                      value={resolved.text.textStrokeWidth ?? 2}
                      min={0}
                      onValueChange={(value) => patchOverrideText({ textStrokeWidth: value })}
                    >
                      <Label.xs tone="muted" className="pointer-events-none shrink-0 select-none text-right">px</Label.xs>
                    </NumberField>
                  </Field>
                </Section.Row>
              ) : null}
              <Field labelPlacement="inline">
                <Field.Label>Shadow</Field.Label>
                <Switch
                  checked={resolved.text.textShadowEnabled ?? false}
                  onCheckedChange={(checked) => patchOverrideText({ textShadowEnabled: checked })}
                />
              </Field>
              {resolved.text.textShadowEnabled ? (
                <>
                  <Section.Row columns={2}>
                    <Field labelPlacement="hidden">
                      <Field.Label>Shadow colour</Field.Label>
                      <ColorField
                        value={resolved.text.textShadowColor ?? DEFAULT_CONTENT_BLACK}
                        onValueChange={(value) => patchOverrideText({ textShadowColor: value })}
                      />
                    </Field>
                    <Field labelPlacement="hidden">
                      <Field.Label>Shadow blur</Field.Label>
                      <NumberField
                        value={resolved.text.textShadowBlur ?? 0}
                        min={0}
                        onValueChange={(value) => patchOverrideText({ textShadowBlur: value })}
                      >
                        <Label.xs tone="muted" className="pointer-events-none shrink-0 select-none text-right">px</Label.xs>
                      </NumberField>
                    </Field>
                  </Section.Row>
                  <Section.Row columns={2}>
                    <Field labelPlacement="hidden">
                      <Field.Label>Shadow offset X</Field.Label>
                      <NumberField
                        value={resolved.text.textShadowOffsetX ?? 0}
                        onValueChange={(value) => patchOverrideText({ textShadowOffsetX: value })}
                      />
                    </Field>
                    <Field labelPlacement="hidden">
                      <Field.Label>Shadow offset Y</Field.Label>
                      <NumberField
                        value={resolved.text.textShadowOffsetY ?? 0}
                        onValueChange={(value) => patchOverrideText({ textShadowOffsetY: value })}
                      />
                    </Field>
                  </Section.Row>
                </>
              ) : null}
            </Section.Body>
          </Section>

          <Section density="compact" className="px-3 py-3">
            <Section.Header>Position<Section.Actions>{cue.override?.box ? <ResetButton onClick={() => resetSection('box')} /> : null}</Section.Actions></Section.Header>
            <Section.Body>
              <Section.Row columns={2}>
                <Field labelPlacement="hidden">
                  <Field.Label>X</Field.Label>
                  <NumberField
                    value={resolved.box.x}
                    onValueChange={(value) => patchOverrideBox({ x: value })}
                  />
                </Field>
                <Field labelPlacement="hidden">
                  <Field.Label>Y</Field.Label>
                  <NumberField
                    value={resolved.box.y}
                    onValueChange={(value) => patchOverrideBox({ y: value })}
                  />
                </Field>
              </Section.Row>
              <Section.Row columns={2}>
                <Field labelPlacement="hidden">
                  <Field.Label>Width</Field.Label>
                  <NumberField
                    value={resolved.box.width}
                    min={0}
                    onValueChange={(value) => patchOverrideBox({ width: value })}
                  />
                </Field>
                <Field labelPlacement="hidden">
                  <Field.Label>Height</Field.Label>
                  <NumberField
                    value={resolved.box.height}
                    min={0}
                    onValueChange={(value) => patchOverrideBox({ height: value })}
                  />
                </Field>
              </Section.Row>
              <Section.Row columns={2}>
                <Field labelPlacement="hidden">
                  <Field.Label>Rotation</Field.Label>
                  <NumberField
                    value={resolved.box.rotation}
                    onValueChange={(value) => patchOverrideBox({ rotation: value })}
                  >
                    <Label.xs tone="muted" className="pointer-events-none shrink-0 select-none text-right">°</Label.xs>
                  </NumberField>
                </Field>
                <Field labelPlacement="hidden">
                  <Field.Label>Opacity</Field.Label>
                  <NumberField
                    value={resolved.box.opacity}
                    min={0}
                    max={1}
                    step={0.05}
                    onValueChange={(value) => patchOverrideBox({ opacity: value })}
                  />
                </Field>
              </Section.Row>
            </Section.Body>
          </Section>

          <Section density="compact" className="px-3 py-3">
            <Section.Header>Transition<Section.Actions>{cue.override?.transition ? <ResetButton onClick={() => resetSection('transition')} /> : null}</Section.Actions></Section.Header>
            <Section.Body>
              <Section.Row columns={2}>
                <Field labelPlacement="hidden">
                  <Field.Label>Transition in</Field.Label>
                  <Select
                    value={resolved.transition.in}
                    onValueChange={(value) => patchOverrideTransition({ in: value })}
                  >
                    {TRANSITION_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
                  </Select>
                </Field>
                <Field labelPlacement="hidden">
                  <Field.Label>Transition out</Field.Label>
                  <Select
                    value={resolved.transition.out}
                    onValueChange={(value) => patchOverrideTransition({ out: value })}
                  >
                    {TRANSITION_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
                  </Select>
                </Field>
              </Section.Row>
              <Field labelPlacement="hidden">
                <Field.Label>Transition duration</Field.Label>
                <NumberField
                  value={resolved.transition.durationMs}
                  min={0}
                  step={50}
                  onValueChange={(value) => patchOverrideTransition({ durationMs: value })}
                >
                  <Label.xs tone="muted" className="pointer-events-none shrink-0 select-none text-right">ms</Label.xs>
                </NumberField>
              </Field>
            </Section.Body>
          </Section>
        </>
      ) : null}

      <Section density="compact" className="px-3 py-3">
        <Section.Body>
          <Button variant="danger" onClick={() => deleteCues([cue.id])}>
            <Trash size={14} /> Delete cue
          </Button>
        </Section.Body>
      </Section>
      </ScrollArea>
    </Panel.Body>
  );
}
