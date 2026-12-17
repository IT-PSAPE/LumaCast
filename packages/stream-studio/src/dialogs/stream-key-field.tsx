import { useState } from 'react';
import { Eye, EyeSlash } from '@phosphor-icons/react';
import { Field, Button, TextField  } from '@lumacast/ui';

export interface StreamKeyFieldProps {
  /** Service-specific field label, e.g. "Stream key". */
  label: string;
  value: string;
  onValueChange: (value: string) => void;
}

/** Masked stream-key input with a reveal toggle. Owns its own reveal state, which resets whenever the host dialog unmounts. */
export function StreamKeyField({ label, value, onValueChange }: StreamKeyFieldProps) {
  const [visible, setVisible] = useState(false);
  return (
    <Field>
      <Field.Label>{label}</Field.Label>
      <TextField
        type={visible ? 'text' : 'password'}
        maxLength={512}
        value={value}
        onValueChange={onValueChange}
      >
        <Button.Icon size="xs" variant="ghost" label={visible ? 'Hide stream key' : 'Show stream key'} onClick={() => setVisible((current) => !current)}>
          {visible ? <EyeSlash /> : <Eye />}
        </Button.Icon>
      </TextField>
    </Field>
  );
}
