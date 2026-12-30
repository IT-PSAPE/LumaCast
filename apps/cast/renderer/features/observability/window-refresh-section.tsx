import type { WorkbenchMode } from '../../types/ui';
import { FigureTable, Figure, FigureRow } from './figure-table';
import { useMetricsStore } from './metrics-store';
import { PAGE_TITLES } from './observability-constants';
import { formatMilliseconds, formatNumber } from './observability-format';
import { SectionShell } from './section-shell';

const MAIN_PAGES: readonly WorkbenchMode[] = ['show', 'stream', 'item-editor'];

export function WindowRefreshSection() {
  const refresh = useMetricsStore((s) => s.windowRefresh);
  const others = (Object.keys(refresh) as WorkbenchMode[]).filter((page) => !MAIN_PAGES.includes(page));
  return (
    <SectionShell title="Window refresh" subtitle="How often this window redraws while each page is open. Outputs, streams and recordings are not included.">
      <FigureTable label="Window refresh by page" columns={['Page', 'Average', 'Slow redraws', 'Longest wait']}>
        {[...MAIN_PAGES, ...others].map((page) => {
          const figures = refresh[page];
          if (!figures) return <FigureRow key={page} name={PAGE_TITLES[page]}><Figure span={3} muted>Not opened yet</Figure></FigureRow>;
          const slowShare = figures.slowFrames / figures.frames;
          return (
            <FigureRow key={page} name={PAGE_TITLES[page]}>
              <Figure>{Math.round((figures.frames * 1000) / figures.totalMs)}/s</Figure>
              <Figure highlight={slowShare > 0.05}>{formatNumber(figures.slowFrames)} ({(slowShare * 100).toFixed(1)}%)</Figure>
              <Figure>{formatMilliseconds(figures.longestMs)}</Figure>
            </FigureRow>
          );
        })}
      </FigureTable>
    </SectionShell>
  );
}
