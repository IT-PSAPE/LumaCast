import { ArrowsHorizontal, ArrowsVertical, Stack, TextAa, TextT } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { Button, Label, Select, Modal, Field } from '@lumacast/ui';
import { FieldIcon, FieldInput } from '../../components/form/field';
import { Section } from '../../components/layout/inspector-section';
import { useSystemFonts } from '../../hooks/use-system-fonts';
import {
  DEFAULT_LYRIC_LAYOUT_CONFIG,
  LYRIC_LAYOUT_CONFIG_LIMITS,
  clampLyricLayoutConfig,
  type LyricLayoutConfig,
} from './lyric-layout-config';

interface LyricLayoutConfigDialogProps {
  isOpen: boolean;
  onClose: () => void;
  config: LyricLayoutConfig;
  onSave: (next: LyricLayoutConfig) => void;
}

export function LyricLayoutConfigDialog({ isOpen, onClose, config, onSave }: LyricLayoutConfigDialogProps) {
  const [draft, setDraft] = useState<LyricLayoutConfig>(config);
  const fontOptions = useSystemFonts(draft.fontFamily);

  useEffect(() => {
    if (isOpen) setDraft(config);
  }, [isOpen, config]);

  if (!isOpen) return null;

  function patch<K extends keyof LyricLayoutConfig>(key: K, value: LyricLayoutConfig[K]) {
    setDraft((prev) => ({ ...prev, [key]: value }));
  }

  function numericPatch<K extends keyof LyricLayoutConfig>(key: K, raw: string, fallback: number) {
    const parsed = Number(raw);
    patch(key, (Number.isFinite(parsed) ? parsed : fallback) as LyricLayoutConfig[K]);
  }

  function handleSubmit() {
    onSave(clampLyricLayoutConfig(draft));
    onClose();
  }

  function handleReset() {
    setDraft(DEFAULT_LYRIC_LAYOUT_CONFIG);
  }

  return (
    <Modal
      open
      onClose={onClose}

      size="md"
      className="max-w-md"

    ><Modal.Header><Modal.Title>Layout settings</Modal.Title></Modal.Header>
      <div data-ui-region="lyric-layout-config" className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <Section.Root>
          <Section.Header><Label.xs>Text box</Label.xs></Section.Header>
          <Section.Body>
            <Section.Row>
              <FieldInput type="number" value={draft.boxWidth} min={LYRIC_LAYOUT_CONFIG_LIMITS.boxWidth.min} max={LYRIC_LAYOUT_CONFIG_LIMITS.boxWidth.max} onChange={(v) => numericPatch('boxWidth', v, DEFAULT_LYRIC_LAYOUT_CONFIG.boxWidth)}>
                <FieldIcon><ArrowsHorizontal className="size-icon-sm" /></FieldIcon>
              </FieldInput>
              <FieldInput type="number" value={draft.boxHeight} min={LYRIC_LAYOUT_CONFIG_LIMITS.boxHeight.min} max={LYRIC_LAYOUT_CONFIG_LIMITS.boxHeight.max} onChange={(v) => numericPatch('boxHeight', v, DEFAULT_LYRIC_LAYOUT_CONFIG.boxHeight)}>
                <FieldIcon><ArrowsVertical className="size-icon-sm" /></FieldIcon>
              </FieldInput>
            </Section.Row>
          </Section.Body>
        </Section.Root>

        <Section.Root>
          <Section.Header><Label.xs>Typography</Label.xs></Section.Header>
          <Section.Body>
            <Section.Row>
              <Field labelPlacement="hidden">
                <Field.Label>Font family</Field.Label>
                <Select
                  value={draft.fontFamily}
                  onValueChange={(v) => patch('fontFamily', v)}
                  className="w-full"
                >
                  {fontOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
                </Select>
              </Field>
              <Field labelPlacement="hidden">
                <Field.Label>Font weight</Field.Label>
                <Select
                  value={draft.fontWeight}
                  onValueChange={(v) => patch('fontWeight', v)}
                  className="w-full"
                >
                  <Select.Option value="100">100</Select.Option>
                  <Select.Option value="200">200</Select.Option>
                  <Select.Option value="300">300</Select.Option>
                  <Select.Option value="400">400</Select.Option>
                  <Select.Option value="500">500</Select.Option>
                  <Select.Option value="600">600</Select.Option>
                  <Select.Option value="700">700</Select.Option>
                  <Select.Option value="800">800</Select.Option>
                  <Select.Option value="900">900</Select.Option>
                </Select>
              </Field>
            </Section.Row>
            <Section.Row>
              <FieldInput type="number" value={draft.fontSize} min={LYRIC_LAYOUT_CONFIG_LIMITS.fontSize.min} max={LYRIC_LAYOUT_CONFIG_LIMITS.fontSize.max} onChange={(v) => numericPatch('fontSize', v, DEFAULT_LYRIC_LAYOUT_CONFIG.fontSize)}>
                <FieldIcon><TextT className="size-icon-sm" /></FieldIcon>
              </FieldInput>
              <FieldInput type="number" value={draft.lineHeight} min={LYRIC_LAYOUT_CONFIG_LIMITS.lineHeight.min} max={LYRIC_LAYOUT_CONFIG_LIMITS.lineHeight.max} step={0.1} onChange={(v) => numericPatch('lineHeight', v, DEFAULT_LYRIC_LAYOUT_CONFIG.lineHeight)}>
                <FieldIcon><TextAa className="size-icon-sm" /></FieldIcon>
              </FieldInput>
            </Section.Row>
          </Section.Body>
        </Section.Root>

        <Section.Root>
          <Section.Header><Label.xs>Slide composition</Label.xs></Section.Header>
          <Section.Body>
            <Section.Row>
              <FieldInput type="number" value={draft.segmentsPerSlide} min={LYRIC_LAYOUT_CONFIG_LIMITS.segmentsPerSlide.min} max={LYRIC_LAYOUT_CONFIG_LIMITS.segmentsPerSlide.max} onChange={(v) => numericPatch('segmentsPerSlide', v, DEFAULT_LYRIC_LAYOUT_CONFIG.segmentsPerSlide)}>
                <FieldIcon><Stack className="size-icon-sm" /></FieldIcon>
              </FieldInput>
            </Section.Row>
          </Section.Body>
        </Section.Root>
      </div>
          <Modal.Footer>{(
        <div className="flex w-full items-center justify-between gap-2">
          <Button variant="ghost" onClick={handleReset}>Reset</Button>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button variant="success" onClick={handleSubmit}>Apply</Button>
          </div>
        </div>
      )}</Modal.Footer>
    </Modal>
  );
}
