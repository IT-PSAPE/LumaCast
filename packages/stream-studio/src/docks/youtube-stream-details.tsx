import { Broadcast } from '@phosphor-icons/react';
import { Banner, Button, Label, StatusDot, cn, type BannerTone, type StatusTone } from '@lumacast/ui';
import type { YouTubeLiveDetails } from '@lumacast/stream-model';

export interface YouTubeStreamDetailsProps {
  title?: string | null;
  details: YouTubeLiveDetails | null;
  loading?: boolean;
  outputState?: 'stopped' | 'connecting' | 'live' | 'error';
  providerHealthFresh?: boolean;
  metricsUnavailableMessage?: string;
  onChooseStream?: () => void;
  onReturn?: () => void;
}

type NoticeSeverity = Extract<BannerTone, 'warning' | 'error' | 'info'>;

const HEALTH_TONES: Record<YouTubeLiveDetails['health'], StatusTone> = { waiting: 'neutral', excellent: 'success', warning: 'warning', error: 'error' };
const OUTPUT_STATE_TONES: Record<NonNullable<YouTubeStreamDetailsProps['outputState']>, StatusTone> = {
  stopped: 'neutral',
  connecting: 'warning',
  live: 'success',
  error: 'error',
};

function formatCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) return '—';
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(Math.floor(value));
}

function getHealthLabel(health: YouTubeLiveDetails['health']): string {
  switch (health) {
    case 'excellent': return 'Excellent';
    case 'warning': return 'Warning';
    case 'error': return 'Error';
    case 'waiting': return 'Waiting for stream';
  }
}

function getOutputStateLabel(state: NonNullable<YouTubeStreamDetailsProps['outputState']>): string {
  switch (state) {
    case 'stopped': return 'Waiting for stream';
    case 'connecting': return 'Connecting';
    case 'live': return 'Streaming';
    case 'error': return 'Error';
  }
}

function getNoticeSeverity(severity: string): NoticeSeverity {
  if (severity === 'warning' || severity === 'error') return severity;
  return 'info';
}

export function YouTubeStreamDetails({ title, details, loading = false, outputState, providerHealthFresh = true, metricsUnavailableMessage, onChooseStream, onReturn }: YouTubeStreamDetailsProps) {
  const streamTitle = details?.title?.trim() || title?.trim();
  if (!streamTitle && !details) return null;

  const outputStateLabel = outputState ? getOutputStateLabel(outputState) : null;
  const providerHealth = details && providerHealthFresh ? details.health : null;
  const providerHealthLabel = providerHealth ? getHealthLabel(providerHealth) : null;
  const notices = details?.notices ?? [];
  const titleContent = <><Broadcast className="size-icon-md shrink-0" aria-hidden="true" /><span className="min-w-0 truncate">{streamTitle || 'Stream details'}</span></>;
  const titleClass = 'text-label-md m-0 flex min-w-0 items-center gap-2 text-primary';

  return (
    <section className={cn('flex min-w-0 flex-col gap-5', onReturn && 'min-h-0 flex-1')} aria-label="Current stream details" aria-busy={loading}>
      {onChooseStream
        ? <Button variant="ghost" size="md" className={cn(titleClass, 'youtube-stream-select-button w-full justify-start px-0 hover:text-brand')} aria-label={streamTitle ? `Choose stream: ${streamTitle}` : 'Choose a stream'} onClick={onChooseStream}>{titleContent}</Button>
        : <div className={titleClass}>{titleContent}</div>}
      {(outputState || providerHealth) && <div className="flex flex-col gap-2">
        {outputState && outputStateLabel && <div className="flex min-w-0 items-center gap-2" role="status" aria-live="polite" aria-atomic="true" aria-label={`Output status: ${outputStateLabel}`}>
          <StatusDot tone={OUTPUT_STATE_TONES[outputState]} />
          <span className="text-label-sm min-w-0 truncate text-secondary">{outputStateLabel}</span>
        </div>}
        {providerHealth && providerHealthLabel && <div className="flex min-w-0 items-center gap-2" role="status" aria-live="polite" aria-atomic="true" aria-label={`Provider health: ${providerHealthLabel}`}>
          <StatusDot tone={HEALTH_TONES[providerHealth]} />
          <span className="text-label-sm min-w-0 truncate text-secondary">YouTube health: {providerHealthLabel}</span>
        </div>}
      </div>}
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex min-w-0 items-start gap-4 px-1">
          <Metric label="Current viewers" value={formatCount(details?.currentViewers)} />
          <Metric label="Views" value={formatCount(details?.viewCount)} />
        </div>
        {metricsUnavailableMessage && <p className="text-label-sm m-0 px-1 text-tertiary">{metricsUnavailableMessage}</p>}
      </div>
      {notices.map((notice, index) => {
        const severity = getNoticeSeverity(notice.severity);
        return (
          <Banner tone={severity} size="sm" key={`${notice.type}-${notice.title}-${index}`}><Banner.Icon /><Banner.Content><Banner.Title>{notice.title}</Banner.Title><Banner.Description>{notice.description}</Banner.Description></Banner.Content></Banner>
        );
      })}
      {onReturn && <Button variant="default" className="mt-auto w-full shrink-0" onClick={onReturn}>Return</Button>}
    </section>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <Label.sm tone="muted">{label}</Label.sm>
      <Label.md tone="primary" weight="strong" className="tabular-nums">{value}</Label.md>
    </div>
  );
}
