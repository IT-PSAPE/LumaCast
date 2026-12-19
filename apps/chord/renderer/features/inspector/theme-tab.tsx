// The universal look every linked cue inherits: preset chips, then Text /
// Position / Effects / Transition / Background sections. Every field commits
// straight to `setTheme`/`setBackground` — there is no local draft state at
// this level (the number/text/colour fields below own their own).
import { TextAlignCenter, TextAlignJustify, TextAlignLeft, TextAlignRight, AlignCenterVertical, AlignBottom, AlignTop, TextItalic, TextUnderline, X } from '@phosphor-icons/react';
import { Field, Banner, Panel, Button, ScrollArea, Section, SegmentedControl, ToggleGroup, Select, Switch, ColorField, NumberField, Tile, Label } from '@lumacast/ui';
import type { TextCaseTransform, TextHorizontalAlign, TextVerticalAlign } from '@lumacast/composition';
import { THEME_PRESETS } from '../../../shared/theme-presets';
import type { MediaFit, TextStyle, TransitionKind } from '../../../shared/project';
import { DEFAULT_CONTENT_BLACK } from '../../../shared/project';
import { useChordStore } from '../../store';
import { describeMediaFailure } from '../../utils/media-failure';
import { useSystemFonts } from './use-system-fonts';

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

const TRANSITION_OPTIONS: Array<{ value: TransitionKind; label: string }> = [
  { value: 'none', label: 'None' },
  { value: 'fade', label: 'Fade' },
  { value: 'slide-up', label: 'Slide up' },
  { value: 'slide-down', label: 'Slide down' },
  { value: 'scale', label: 'Scale' },
];

const FIT_OPTIONS: Array<{ value: MediaFit; label: string }> = [
  { value: 'cover', label: 'Cover' },
  { value: 'contain', label: 'Contain' },
  { value: 'fill', label: 'Fill' },
];

export function ThemeTab({ onImportBackground, onRelinkBackground }: { onImportBackground: () => void; onRelinkBackground: () => void }) {
  const theme = useChordStore((s) => s.document.project.theme);
  const composition = useChordStore((s) => s.document.project.composition);
  const background = useChordStore((s) => s.document.project.background);
  const backgroundUrl = useChordStore((s) => s.media.backgroundUrl);
  const backgroundMissing = useChordStore((s) => s.mediaMissing.background);
  const backgroundFailure = useChordStore((s) => s.mediaFailures.background);
  const setTheme = useChordStore((s) => s.setTheme);
  const applyPreset = useChordStore((s) => s.applyPreset);
  const setBackground = useChordStore((s) => s.setBackground);
  const fontOptions = useSystemFonts(theme.text.fontFamily);

  function patchText(patch: Partial<TextStyle>) {
    setTheme({ text: { ...theme.text, ...patch } });
  }
  // Field-only edits (fit/dim/blur/loop) must keep the already-resolved
  // media url — only picking new media (`importBackground`) or switching to
  // a plain colour actually change what `media.backgroundUrl` should be.
  function patchBackgroundMedia(patch: Partial<Extract<typeof background, { kind: 'image' | 'video' }>>) {
    if (background.kind === 'color') return;
    setBackground({ ...background, ...patch } as typeof background, backgroundUrl);
  }
  function patchBox(patch: Partial<typeof theme.box>) {
    setTheme({ box: { ...theme.box, ...patch } });
  }
  function patchTransition(patch: Partial<typeof theme.transition>) {
    setTheme({ transition: { ...theme.transition, ...patch } });
  }

  function centerHorizontally() {
    patchBox({ x: Math.round((composition.width - theme.box.width) / 2) });
  }
  function lowerThird() {
    const height = Math.round(composition.height * 0.22);
    patchBox({ y: Math.round(composition.height * 0.68), height });
  }

  const styleToggles = [theme.text.italic ? 'italic' : null, theme.text.underline ? 'underline' : null].filter(
    (v): v is string => v !== null,
  );

  return (
    <Panel.Body>
      <ScrollArea className="size-full" viewportClassName="[&>div]:flex [&>div]:flex-col [&>div]:divide-y [&>div]:divide-primary">
      <Section density="compact" className="px-3 py-3">
        <Section.Header>Preset</Section.Header>
        <Section.Body>
          <div className="grid grid-cols-3 gap-1">
            {THEME_PRESETS.map((preset) => (
              <Tile key={preset.id} selected={theme.presetId === preset.id} aria-label={preset.label} onClick={() => applyPreset(preset.id)}>
                <Tile.Media aspect="3 / 1">
                  <Label.sm weight="strong" className="flex size-full items-center justify-center" style={{ backgroundColor: preset.swatch.background, color: preset.swatch.text }}>Aa</Label.sm>
                </Tile.Media>
                <Tile.Caption>{preset.label}</Tile.Caption>
              </Tile>
            ))}
          </div>
        </Section.Body>
      </Section>

      <Section density="compact" className="px-3 py-3">
        <Section.Header>Text</Section.Header>
        <Section.Body>
          <Section.Row columns={2}>
            <Field labelPlacement="hidden">
              <Field.Label>Font family</Field.Label>
              <Select
                value={theme.text.fontFamily}
                onValueChange={(value) => patchText({ fontFamily: value })}
              >
                {fontOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
              </Select>
            </Field>
            <Field labelPlacement="hidden">
              <Field.Label>Weight</Field.Label>
              <Select
                value={theme.text.weight ?? '400'}
                onValueChange={(value) => patchText({ weight: value })}
              >
                {WEIGHT_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
              </Select>
            </Field>
          </Section.Row>
          <Section.Row columns={2}>
            <Field labelPlacement="hidden">
              <Field.Label>Font size</Field.Label>
              <NumberField
                value={theme.text.fontSize}
                min={1}
                onValueChange={(value) => patchText({ fontSize: value })}
              >
                <Label.sm tone="muted" className="pointer-events-none shrink-0 select-none text-right">px</Label.sm>
              </NumberField>
            </Field>
            <Field labelPlacement="hidden">
              <Field.Label>Line height</Field.Label>
              <NumberField
                value={theme.text.lineHeight ?? 1.2}
                step={0.05}
                min={0.5}
                max={4}
                onValueChange={(value) => patchText({ lineHeight: value })}
              />
            </Field>
          </Section.Row>
          <Section.Row columns={2}>
            <Field labelPlacement="hidden">
              <Field.Label>Letter spacing</Field.Label>
              <NumberField
                value={theme.text.letterSpacing ?? 0}
                step={0.5}
                onValueChange={(value) => patchText({ letterSpacing: value })}
              />
            </Field>
            <Field labelPlacement="hidden">
              <Field.Label>Text colour</Field.Label>
              <ColorField value={theme.text.color} onValueChange={(value) => patchText({ color: value })} />
            </Field>
          </Section.Row>
          <Section.Row columns={2}>
            <ToggleGroup
              aria-label="Text style"
              className="w-full"
              value={styleToggles}
              onValueChange={(list) => {
                patchText({ italic: list.includes('italic'), underline: list.includes('underline') });
              }}
            >
              <ToggleGroup.Icon value="italic" label="Italic" fullWidth>
                <TextItalic size={14} />
              </ToggleGroup.Icon>
              <ToggleGroup.Icon value="underline" label="Underline" fullWidth>
                <TextUnderline size={14} />
              </ToggleGroup.Icon>
            </ToggleGroup>
            <Field labelPlacement="hidden">
              <Field.Label>Case</Field.Label>
              <Select
                value={theme.text.caseTransform ?? 'none'}
                onValueChange={(value) => patchText({ caseTransform: value })}
              >
                {CASE_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
              </Select>
            </Field>
          </Section.Row>
          <div className="flex gap-1.5">
            <SegmentedControl
              aria-label="Horizontal alignment"
              fill
              className="w-full"
              value={theme.text.alignment}
              onValueChange={(value) => patchText({ alignment: value as TextHorizontalAlign })}
            >
              <SegmentedControl.Icon fill value="left" title="Align left" aria-label="Align left"><TextAlignLeft size={14} /></SegmentedControl.Icon>
              <SegmentedControl.Icon fill value="center" title="Align centre" aria-label="Align centre"><TextAlignCenter size={14} /></SegmentedControl.Icon>
              <SegmentedControl.Icon fill value="right" title="Align right" aria-label="Align right"><TextAlignRight size={14} /></SegmentedControl.Icon>
              <SegmentedControl.Icon fill value="justify" title="Justify" aria-label="Justify"><TextAlignJustify size={14} /></SegmentedControl.Icon>
            </SegmentedControl>
            <SegmentedControl
              aria-label="Vertical alignment"
              fill
              className="w-full"
              value={theme.text.verticalAlign ?? 'middle'}
              onValueChange={(value) => patchText({ verticalAlign: value as TextVerticalAlign })}
            >
              <SegmentedControl.Icon fill value="top" title="Align top" aria-label="Align top"><AlignTop size={14} /></SegmentedControl.Icon>
              <SegmentedControl.Icon fill value="middle" title="Align middle" aria-label="Align middle"><AlignCenterVertical size={14} /></SegmentedControl.Icon>
              <SegmentedControl.Icon fill value="bottom" title="Align bottom" aria-label="Align bottom"><AlignBottom size={14} /></SegmentedControl.Icon>
            </SegmentedControl>
          </div>
          <Field labelPlacement="inline">
            <Field.Label>Auto-fit</Field.Label>
            <Switch
              checked={theme.text.autoFit ?? false}
              onCheckedChange={(checked) => patchText({ autoFit: checked })}
            />
          </Field>
          {theme.text.autoFit ? (
            <Field labelPlacement="hidden">
              <Field.Label>Max font size</Field.Label>
              <NumberField
                value={theme.text.autoFitMaxFontSize ?? theme.text.fontSize}
                min={1}
                onValueChange={(value) => patchText({ autoFitMaxFontSize: value })}
              >
                <Label.sm tone="muted" className="pointer-events-none shrink-0 select-none text-right">px</Label.sm>
              </NumberField>
            </Field>
          ) : null}
        </Section.Body>
      </Section>

      <Section density="compact" className="px-3 py-3">
        <Section.Header>Position</Section.Header>
        <Section.Body>
          <Section.Row columns={2}>
            <Field labelPlacement="hidden">
              <Field.Label>X</Field.Label>
              <NumberField value={theme.box.x} onValueChange={(value) => patchBox({ x: value })} />
            </Field>
            <Field labelPlacement="hidden">
              <Field.Label>Y</Field.Label>
              <NumberField value={theme.box.y} onValueChange={(value) => patchBox({ y: value })} />
            </Field>
          </Section.Row>
          <Section.Row columns={2}>
            <Field labelPlacement="hidden">
              <Field.Label>Width</Field.Label>
              <NumberField
                value={theme.box.width}
                min={0}
                onValueChange={(value) => patchBox({ width: value })}
              />
            </Field>
            <Field labelPlacement="hidden">
              <Field.Label>Height</Field.Label>
              <NumberField
                value={theme.box.height}
                min={0}
                onValueChange={(value) => patchBox({ height: value })}
              />
            </Field>
          </Section.Row>
          <Section.Row columns={2}>
            <Field labelPlacement="hidden">
              <Field.Label>Rotation</Field.Label>
              <NumberField value={theme.box.rotation} onValueChange={(value) => patchBox({ rotation: value })}>
                <Label.sm tone="muted" className="pointer-events-none shrink-0 select-none text-right">°</Label.sm>
              </NumberField>
            </Field>
            <Field labelPlacement="hidden">
              <Field.Label>Opacity</Field.Label>
              <NumberField
                value={theme.box.opacity}
                min={0}
                max={1}
                step={0.05}
                onValueChange={(value) => patchBox({ opacity: value })}
              />
            </Field>
          </Section.Row>
          <div className="flex gap-1.5">
            <Button onClick={centerHorizontally}>Center horizontally</Button>
            <Button onClick={lowerThird}>Lower third</Button>
          </div>
        </Section.Body>
      </Section>

      <Section density="compact" className="px-3 py-3">
        <Section.Header>Effects</Section.Header>
        <Section.Body>
          <Field labelPlacement="inline">
            <Field.Label>Stroke</Field.Label>
            <Switch
              checked={theme.text.textStrokeEnabled ?? false}
              onCheckedChange={(checked) => patchText({ textStrokeEnabled: checked })}
            />
          </Field>
          {theme.text.textStrokeEnabled ? (
            <Section.Row columns={2}>
              <Field labelPlacement="hidden">
                <Field.Label>Stroke colour</Field.Label>
                <ColorField
                  value={theme.text.textStrokeColor ?? DEFAULT_CONTENT_BLACK}
                  onValueChange={(value) => patchText({ textStrokeColor: value })}
                />
              </Field>
              <Field labelPlacement="hidden">
                <Field.Label>Stroke width</Field.Label>
                <NumberField
                  value={theme.text.textStrokeWidth ?? 2}
                  min={0}
                  onValueChange={(value) => patchText({ textStrokeWidth: value })}
                >
                  <Label.sm tone="muted" className="pointer-events-none shrink-0 select-none text-right">px</Label.sm>
                </NumberField>
              </Field>
            </Section.Row>
          ) : null}

          <Field labelPlacement="inline">
            <Field.Label>Shadow</Field.Label>
            <Switch
              checked={theme.text.textShadowEnabled ?? false}
              onCheckedChange={(checked) => patchText({ textShadowEnabled: checked })}
            />
          </Field>
          {theme.text.textShadowEnabled ? (
            <>
              <Section.Row columns={2}>
                <Field labelPlacement="hidden">
                  <Field.Label>Shadow colour</Field.Label>
                  <ColorField
                    value={theme.text.textShadowColor ?? DEFAULT_CONTENT_BLACK}
                    onValueChange={(value) => patchText({ textShadowColor: value })}
                  />
                </Field>
                <Field labelPlacement="hidden">
                  <Field.Label>Shadow blur</Field.Label>
                  <NumberField
                    value={theme.text.textShadowBlur ?? 0}
                    min={0}
                    onValueChange={(value) => patchText({ textShadowBlur: value })}
                  >
                    <Label.sm tone="muted" className="pointer-events-none shrink-0 select-none text-right">px</Label.sm>
                  </NumberField>
                </Field>
              </Section.Row>
              <Section.Row columns={2}>
                <Field labelPlacement="hidden">
                  <Field.Label>Shadow offset X</Field.Label>
                  <NumberField
                    value={theme.text.textShadowOffsetX ?? 0}
                    onValueChange={(value) => patchText({ textShadowOffsetX: value })}
                  />
                </Field>
                <Field labelPlacement="hidden">
                  <Field.Label>Shadow offset Y</Field.Label>
                  <NumberField
                    value={theme.text.textShadowOffsetY ?? 0}
                    onValueChange={(value) => patchText({ textShadowOffsetY: value })}
                  />
                </Field>
              </Section.Row>
            </>
          ) : null}
        </Section.Body>
      </Section>

      <Section density="compact" className="px-3 py-3">
        <Section.Header>Transition</Section.Header>
        <Section.Body>
          <Section.Row columns={2}>
            <Field labelPlacement="hidden">
              <Field.Label>Transition in</Field.Label>
              <Select
                value={theme.transition.in}
                onValueChange={(value) => patchTransition({ in: value })}
              >
                {TRANSITION_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
              </Select>
            </Field>
            <Field labelPlacement="hidden">
              <Field.Label>Transition out</Field.Label>
              <Select
                value={theme.transition.out}
                onValueChange={(value) => patchTransition({ out: value })}
              >
                {TRANSITION_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
              </Select>
            </Field>
          </Section.Row>
          <Field labelPlacement="hidden">
            <Field.Label>Transition duration</Field.Label>
            <NumberField
              value={theme.transition.durationMs}
              min={0}
              step={50}
              onValueChange={(value) => patchTransition({ durationMs: value })}
            >
              <Label.sm tone="muted" className="pointer-events-none shrink-0 select-none text-right">ms</Label.sm>
            </NumberField>
          </Field>
        </Section.Body>
      </Section>

      <Section density="compact" className="px-3 py-3">
        <Section.Header>Background</Section.Header>
        <Section.Body>
          <SegmentedControl
            aria-label="Background kind"
            fill
            value={background.kind}
            onValueChange={(value) => {
              if (value === 'color') setBackground({ kind: 'color', color: background.kind === 'color' ? background.color : DEFAULT_CONTENT_BLACK }, null);
              else onImportBackground();
            }}
          >
            <SegmentedControl.Label fill value="color">Colour</SegmentedControl.Label>
            <SegmentedControl.Label fill value="image">Image</SegmentedControl.Label>
            <SegmentedControl.Label fill value="video">Video</SegmentedControl.Label>
          </SegmentedControl>

          {background.kind === 'color' ? (
            <Field labelPlacement="hidden">
              <Field.Label>Background colour</Field.Label>
              <ColorField
                value={background.color}
                onValueChange={(value) => setBackground({ kind: 'color', color: value }, null)}
              />
            </Field>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="text-label-sm min-w-0 flex-1 truncate text-secondary">{background.media.name}</span>
                <div className="flex shrink-0 gap-1">
                  <Button variant="ghost" onClick={onImportBackground}>Choose…</Button>
                  <Button.Icon
                    label="Remove background"
                    onClick={() => setBackground({ kind: 'color', color: DEFAULT_CONTENT_BLACK }, null)}
                  >
                    <X size={14} />
                  </Button.Icon>
                </div>
              </div>
              {backgroundMissing ? (
                <Banner tone="error" size="sm">
                  <Banner.Icon />
                  <Banner.Content><span className="break-all">{describeMediaFailure('Background', backgroundFailure)}</span></Banner.Content>
                  <Banner.Actions><Button variant="ghost" onClick={onRelinkBackground}>Relink…</Button></Banner.Actions>
                </Banner>
              ) : null}
              <Field labelPlacement="hidden">
                <Field.Label>Background fit</Field.Label>
                <Select
                  value={background.fit}
                  onValueChange={(value) => patchBackgroundMedia({ fit: value })}
                >
                  {FIT_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
                </Select>
              </Field>
              <Field>
                <Field.Label>Dim</Field.Label>
                <NumberField
                  value={background.dim}
                  min={0}
                  max={1}
                  step={0.05}
                  onValueChange={(value) => patchBackgroundMedia({ dim: value })}
                />
              </Field>
              <Field>
                <Field.Label>Blur</Field.Label>
                <NumberField
                  value={background.blur}
                  min={0}
                  max={40}
                  onValueChange={(value) => patchBackgroundMedia({ blur: value })}
                >
                  <Label.sm tone="muted" className="pointer-events-none shrink-0 select-none text-right">px</Label.sm>
                </NumberField>
              </Field>
              {background.kind === 'video' ? (
                <Field labelPlacement="inline">
                  <Field.Label>Loop</Field.Label>
                  <Switch
                    checked={background.loop}
                    onCheckedChange={(checked) => patchBackgroundMedia({ loop: checked })}
                  />
                </Field>
              ) : null}
            </>
          )}
        </Section.Body>
      </Section>
      </ScrollArea>
    </Panel.Body>
  );
}
