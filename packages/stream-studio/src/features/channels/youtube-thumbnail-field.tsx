import { useRef, useState } from 'react';
import { Image as ImageIcon } from '@phosphor-icons/react';
import { Body, Button, Label, SegmentedControl, Spinner, TextField } from '@lumacast/ui';
import type { StreamAPI, YouTubeThumbnail, YouTubeThumbnailResult } from '@lumacast/stream-model';
import { formatBytes } from './channel-format';

export interface YouTubeThumbnailFieldProps {
  api: Pick<StreamAPI, 'chooseYouTubeThumbnail' | 'fetchYouTubeThumbnail'>;
  value: YouTubeThumbnail | null;
  /** The picture YouTube shows now. It can be replaced, not taken away. */
  currentUrl?: string;
  disabled: boolean;
  onChange(value: YouTubeThumbnail | null): void;
}

function problemText(result: Extract<YouTubeThumbnailResult, { problem: string }>): string {
  if (result.problem === 'too-large') return `${result.name} is ${Math.ceil(result.bytes / (1024 * 1024))} MB. YouTube takes up to 50 MB.`;
  return result.problem === 'not-found' ? 'There is no image at this address.' : `${result.name} is not a JPG or PNG image.`;
}

export function YouTubeThumbnailField({ api, value, currentUrl = '', disabled, onChange }: YouTubeThumbnailFieldProps) {
  const [source, setSource] = useState<'file' | 'url'>('file');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const request = useRef(0);

  async function pick(load: () => Promise<YouTubeThumbnailResult | null>, failed: string): Promise<void> {
    const id = ++request.current;
    setBusy(true);
    setProblem('');
    try {
      const result = await load();
      if (id !== request.current || !result) return;
      if ('problem' in result) setProblem(problemText(result));
      else onChange(result);
    } catch {
      if (id === request.current) setProblem(failed);
    } finally {
      if (id === request.current) setBusy(false);
    }
  }

  const choose = () => void pick(() => api.chooseYouTubeThumbnail(), 'This file could not be opened.');
  const download = () => void pick(() => api.fetchYouTubeThumbnail(url.trim()), 'There is no image at this address.');
  const picture = value?.previewUrl || currentUrl;
  const note = value ? `${value.name}, ${formatBytes(value.bytes)}` : 'JPG or PNG, up to 50 MB';

  return (
    <div role="group" aria-label="Thumbnail" className="flex min-w-0 flex-col gap-1">
      <Label.md tone="secondary">Thumbnail</Label.md>
      <div className="flex min-w-0 items-start gap-4">
        <div className="flex aspect-video w-40 shrink-0 items-center justify-center overflow-hidden rounded-control bg-tertiary text-tertiary">
          {busy ? <Spinner size="md" label="Loading image" />
            : picture ? <img src={picture} alt="" className="size-full object-cover" draggable={false} />
              : <ImageIcon aria-hidden="true" className="size-icon-lg" />}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <SegmentedControl
            aria-label="Thumbnail source"
            className="self-start"
            value={source}
            onValueChange={(next) => { request.current += 1; setBusy(false); setProblem(''); setSource(next === 'url' ? 'url' : 'file'); }}
          >
            <SegmentedControl.Label value="file" disabled={disabled}>Upload File</SegmentedControl.Label>
            <SegmentedControl.Label value="url" disabled={disabled}>Image URL</SegmentedControl.Label>
          </SegmentedControl>
          <div className="flex min-w-0 items-center gap-2">
            {source === 'file'
              ? <Button disabled={disabled || busy} onClick={choose}>{picture ? 'Replace…' : 'Choose Image…'}</Button>
              : <>
                <TextField
                  type="url"
                  aria-label="Image address"
                  className="flex-1"
                  placeholder="https://"
                  maxLength={2048}
                  value={url}
                  disabled={disabled}
                  onValueChange={(next) => { setUrl(next); setProblem(''); }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter') return;
                    event.preventDefault();
                    if (url.trim() && !busy) download();
                  }}
                />
                <Button disabled={disabled || busy || !url.trim()} onClick={download}>{problem ? 'Try Again' : 'Get Image'}</Button>
              </>}
            {value ? <Button disabled={disabled || busy} onClick={() => { setProblem(''); onChange(null); }}>Remove</Button> : null}
          </div>
          {problem ? <Body.sm role="alert" tone="error">{problem}</Body.sm> : <Body.sm tone="muted" className="wrap-anywhere">{note}</Body.sm>}
        </div>
      </div>
    </div>
  );
}
