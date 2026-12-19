import { useState } from 'react';
import { Field, TextField } from '@lumacast/ui';
import { MAX_CUSTOM_STREAM_SERVER_LENGTH } from '@lumacast/stream-model';

/** Reject oversized URLs intact so a pasted credential is never silently truncated. */
export function CustomServerField({ value, onValueChange }: { value: string; onValueChange(value: string): void }) {
  const [tooLong, setTooLong] = useState(false);
  return (
    <Field invalid={tooLong}>
      <Field.Label>Server URL</Field.Label>
      <TextField
        placeholder="RTMP(S), srt://, or rist:// URL"
        value={value}
        onValueChange={(next) => {
          if (next.length > MAX_CUSTOM_STREAM_SERVER_LENGTH) {
            setTooLong(true);
            return;
          }
          setTooLong(false);
          onValueChange(next);
        }}
      />
      {tooLong && <Field.Error>Server URL must be 2,048 characters or fewer. The previous URL was kept.</Field.Error>}
    </Field>
  );
}
