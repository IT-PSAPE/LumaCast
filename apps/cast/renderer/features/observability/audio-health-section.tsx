import { gainToDb } from '@lumacast/ui';
import { useMetricsStore } from './metrics-store';
import { SectionShell } from './section-shell';
import { Stat, StatGrid } from './stat';
import { formatMilliseconds, formatNumber } from './observability-format';

const STATES: Partial<Record<AudioContextState, string>> = { running: 'Running', suspended: 'Paused', closed: 'Closed' };

export function AudioHealthSection() {
  const audio = useMetricsStore((s) => s.audioHealth);
  return (
    <SectionShell title="Show sound">
      {!audio ? (
        <p className="text-body-sm text-tertiary">No sound or video has been opened in Show yet.</p>
      ) : (
        <StatGrid>
          <Stat label="State" value={(audio.contextState && STATES[audio.contextState]) ?? 'Interrupted'} highlight={audio.contextState !== 'running'} />
          <Stat label="Level" value={audio.peakLevel > 0 ? `${gainToDb(audio.peakLevel).toFixed(1)} dB` : 'Silent'} />
          <Stat label="Clipping" value={audio.clippingDetected ? 'Yes' : 'No'} highlight={audio.clippingDetected} />
          <Stat label="Delay" value={formatMilliseconds(audio.baseLatencyMs + audio.outputLatencyMs)} />
          <Stat label="Sample rate" value={`${formatNumber(audio.sampleRate)} Hz`} />
        </StatGrid>
      )}
    </SectionShell>
  );
}
