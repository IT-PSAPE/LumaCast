import { IMAGE_CACHE_MAX_BYTES, useImageCacheStats } from '@lumacast/canvas';
import { SectionShell } from './section-shell';
import { Stat, StatGrid } from './stat';
import { formatBytes, formatNumber } from './observability-format';

export function ImageCacheSection() {
  const stats = useImageCacheStats();
  return (
    <SectionShell title="Image cache">
      <StatGrid>
        <Stat label="Images ready" value={formatNumber(stats.loadedCount)} />
        <Stat label="Loading" value={formatNumber(stats.loadingCount)} />
        <Stat label="Could not be loaded" value={formatNumber(stats.errorCount)} highlight={stats.errorCount > 0} />
        <Stat label="Memory" value={`${formatBytes(stats.totalEstimatedBytes)} of ${formatBytes(IMAGE_CACHE_MAX_BYTES)}`} />
      </StatGrid>
    </SectionShell>
  );
}
