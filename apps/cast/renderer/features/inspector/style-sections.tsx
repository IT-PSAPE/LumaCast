import type { StrokePosition } from '@lumacast/composition';
import { ColorField, Field, InspectorField, InspectorSection, Select } from '@lumacast/ui';
import { FieldInput } from '../../components/form/field';
import { parseNumber } from '../../utils/slides';

// Fill, Outline and Drop shadow: the sections that switch on and off. A shape's own look and a text element's letters
// (and its box) carry the same fields, so one set of sections serves all three.

export interface OutlineValue {
  strokeEnabled: boolean;
  strokeColor: string;
  strokePosition: StrokePosition;
  strokeWidth: number;
}

export interface ShadowValue {
  shadowEnabled: boolean;
  shadowColor: string;
  shadowOffsetX: number;
  shadowOffsetY: number;
  shadowBlur: number;
}

interface FillSectionProps {
  title: string;
  enabled: boolean;
  color: string;
  disabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onColorChange: (color: string) => void;
}

export function FillSection({ title, enabled, color, disabled, onEnabledChange, onColorChange }: FillSectionProps) {
  return (
    <InspectorSection enabled={enabled} onEnabledChange={onEnabledChange} disabled={disabled}>
      <InspectorSection.Header>{title}</InspectorSection.Header>
      <InspectorSection.Body>
        <InspectorField label="Color">
          <ColorField value={color} onValueChange={onColorChange} />
        </InspectorField>
      </InspectorSection.Body>
    </InspectorSection>
  );
}

interface StyleSectionProps<Value> {
  title: string;
  value: Value;
  disabled: boolean;
  onChange: (patch: Partial<Value>) => void;
}

export function OutlineSection({ title, value, disabled, onChange }: StyleSectionProps<OutlineValue>) {
  return (
    <InspectorSection enabled={value.strokeEnabled} onEnabledChange={(strokeEnabled) => onChange({ strokeEnabled })} disabled={disabled}>
      <InspectorSection.Header>{title}</InspectorSection.Header>
      <InspectorSection.Body>
        <InspectorField label="Color">
          <ColorField value={value.strokeColor} onValueChange={(strokeColor) => onChange({ strokeColor })} />
        </InspectorField>
        <InspectorSection.Row columns={2}>
          <Field labelPlacement="hidden">
            <Field.Label>Outline position</Field.Label>
            <Select value={value.strokePosition} onValueChange={(strokePosition: string) => onChange({ strokePosition: strokePosition as StrokePosition })} className="w-full">
              <Select.Option value="inside">Inside</Select.Option>
              <Select.Option value="center">Center</Select.Option>
              <Select.Option value="outside">Outside</Select.Option>
            </Select>
          </Field>
          <FieldInput
            type="number"
            prefix="Width"
            suffix="px"
            ariaLabel="Outline width"
            value={value.strokeWidth}
            onChange={(next) => onChange({ strokeWidth: Math.max(0, parseNumber(next, value.strokeWidth)) })}
          />
        </InspectorSection.Row>
      </InspectorSection.Body>
    </InspectorSection>
  );
}

export function ShadowSection({ title, value, disabled, onChange }: StyleSectionProps<ShadowValue>) {
  return (
    <InspectorSection enabled={value.shadowEnabled} onEnabledChange={(shadowEnabled) => onChange({ shadowEnabled })} disabled={disabled}>
      <InspectorSection.Header>{title}</InspectorSection.Header>
      <InspectorSection.Body>
        <InspectorField label="Color">
          <ColorField value={value.shadowColor} onValueChange={(shadowColor) => onChange({ shadowColor })} />
        </InspectorField>
        <InspectorSection.Row columns={3}>
          <FieldInput type="number" prefix="X" ariaLabel="Shadow X offset" value={value.shadowOffsetX} onChange={(next) => onChange({ shadowOffsetX: parseNumber(next, value.shadowOffsetX) })} />
          <FieldInput type="number" prefix="Y" ariaLabel="Shadow Y offset" value={value.shadowOffsetY} onChange={(next) => onChange({ shadowOffsetY: parseNumber(next, value.shadowOffsetY) })} />
          <FieldInput type="number" prefix="Blur" ariaLabel="Shadow blur" value={value.shadowBlur} onChange={(next) => onChange({ shadowBlur: Math.max(0, parseNumber(next, value.shadowBlur)) })} />
        </InspectorSection.Row>
      </InspectorSection.Body>
    </InspectorSection>
  );
}
