import { useMetricsStore } from './metrics-store';
import { SectionShell } from './section-shell';
import { Stat, StatGrid } from './stat';
import { formatBytes, formatDuration, formatMilliseconds } from './observability-format';

/** The window and the process behind it. The status bar has the figures of the whole app. */
export function MemorySection() {
  const window = useMetricsStore((s) => s.rendererMemory);
  const main = useMetricsStore((s) => s.systemMetrics);
  return (
    <SectionShell title="Memory and CPU" subtitle="The status bar shows the total for all of LumaCast.">
      {!window && !main ? <p className="text-body-sm text-tertiary">Measuring…</p> : (
        <StatGrid>
          {window ? <Stat label="Window memory" value={`${formatBytes(window.jsHeapSizeBytes)} of ${formatBytes(window.jsHeapLimitBytes)}`} highlight={window.jsHeapSizeBytes > window.jsHeapLimitBytes * 0.8} /> : null}
          {main ? (
            <>
              <Stat label="Background memory" value={formatBytes(main.main.rssBytes)} />
              <Stat label="Background CPU" value={`${main.main.cpuPercent.toFixed(1)}%`} highlight={main.main.cpuPercent > 60} />
              <Stat label="Background longest wait" value={formatMilliseconds(main.main.eventLoopLag.maxMs)} highlight={main.main.eventLoopLag.maxMs > 50} />
              <Stat label="Open for" value={formatDuration(main.uptimeSeconds * 1000)} />
            </>
          ) : null}
        </StatGrid>
      )}
    </SectionShell>
  );
}
