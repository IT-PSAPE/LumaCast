import { InspectorField, Select } from '@lumacast/ui';

export interface Choice {
  value: string;
  label: string;
}

/** Picks one thing out of a list. `prompt` shows until one is picked, and when the one picked no longer exists. */
export function ChoiceField({ label, value, choices, prompt, onChange }: { label: string; value: string | null | undefined; choices: readonly Choice[]; prompt?: string; onChange: (value: string) => void }) {
  const none = choices.length === 0;
  return (
    <InspectorField label={label}>
      <Select value={value ?? ''} onValueChange={onChange} disabled={none} placeholder={none ? 'None yet' : prompt}>
        {choices.map((choice) => <Select.Option key={choice.value} value={choice.value}>{choice.label}</Select.Option>)}
      </Select>
    </InspectorField>
  );
}
