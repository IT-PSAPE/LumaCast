import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLatest } from '@renderer/hooks/use-latest';
import type { LogReadResult, LogSessionSummary } from '@lumacast/protocol';
import { SectionShell } from './section-shell';
import { formatBytes, lineColor } from './observability-format';
import { Badge, Button, Label, ListRow, SegmentedControl } from '@lumacast/ui';
import { castApi, guarded } from '@renderer/runtime/cast-gateway';

type LogLevelFilter = 'all' | 'INFO' | 'WARN' | 'ERROR';

export function LogViewerSection() {
  const [sessions, setSessions] = useState<LogSessionSummary[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [tailOffset, setTailOffset] = useState(0);
  // The polled closure reads the newest offset without the effect re-running
  // (and restarting the live tail) on every offset change.
  const tailOffsetRef = useLatest(tailOffset);
  const [levelFilter, setLevelFilter] = useState<LogLevelFilter>('all');
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState(false);
  const [readError, setReadError] = useState(false);
  const [tailError, setTailError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const lineContainerRef = useRef<HTMLDivElement>(null);
  const userScrolledRef = useRef(false);

  const refreshSessions = useCallback(async () => {
    try {
      const next = await castApi.obsListLogSessions();
      setListError(false);
      setSessions(next);
      setSelected((previous) => {
        if (previous && next.some((session) => session.path === previous)) return previous;
        return (next.find((session) => session.isCurrent) ?? next[0])?.path ?? null;
      });
      if (next.length === 0) {
        setLines([]);
        setLoading(false);
        setReadError(false);
        setTailError(false);
        setTailOffset(0);
      }
      return true;
    } catch (error) {
      console.error('[obs] failed to list log sessions', error);
      setListError(true);
      return false;
    }
  }, []);

  async function handleRefresh() {
    if (await refreshSessions()) setReloadKey((key) => key + 1);
  }

  useEffect(() => {
    void refreshSessions();
  }, [refreshSessions]);

  const selectedIsCurrent = sessions.some((entry) => entry.path === selected && entry.isCurrent);

  // Initial load + tail of selected session.
  useEffect(() => {
    if (!selected) return undefined;
    let cancelled = false;
    let intervalId: number | undefined;
    let tailPending = false;

    async function pollTail() {
      if (tailPending) return;
      tailPending = true;
      try {
        const result = await castApi.obsReadLogSession(selected!, tailOffsetRef.current, 1000);
        if (cancelled) return;
        setTailError(false);
        if (result.lines.length > 0) setLines((prev) => prev.concat(result.lines).slice(-5000));
        setTailOffset(result.nextOffset);
      } catch (error) {
        if (!cancelled) {
          console.error('[obs] log tail failed', error);
          setTailError(true);
        }
      } finally {
        tailPending = false;
      }
    }

    async function loadInitial() {
      setLoading(true);
      setReadError(false);
      setTailError(false);
      try {
        const result: LogReadResult = await castApi.obsReadLogSession(selected!, -1, 2000);
        if (cancelled) return;
        setLines(result.lines);
        setTailOffset(result.nextOffset);
        if (selectedIsCurrent) intervalId = window.setInterval(() => void pollTail(), 1500);
      } catch (error) {
        if (!cancelled) {
          console.error('[obs] failed to read log session', error);
          setLines([]);
          setReadError(true);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void loadInitial();

    return () => {
      cancelled = true;
      if (intervalId !== undefined) window.clearInterval(intervalId);
    };
  }, [selected, selectedIsCurrent, reloadKey, tailOffsetRef]);

  // Auto-scroll to bottom on new lines unless the user has scrolled away.
  useEffect(() => {
    const container = lineContainerRef.current;
    if (!container) return;
    if (userScrolledRef.current) return;
    container.scrollTop = container.scrollHeight;
  }, [lines]);

  const filteredLines = useMemo(() => {
    if (levelFilter === 'all') return lines;
    return lines.filter((line) => line.includes(` ${levelFilter} `));
  }, [lines, levelFilter]);

  function handleScroll() {
    const container = lineContainerRef.current;
    if (!container) return;
    const atBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 24;
    userScrolledRef.current = !atBottom;
  }

  function handleCopyPath() {
    if (selected) void guarded('Copy log path', () => castApi.writeClipboardText(selected));
  }

  function handleOpenFolder() {
    void guarded('Open log folder', () => castApi.obsOpenLogFolder());
  }

  return (
    <SectionShell
      title="Logs"
      subtitle="Session log files written by the main process. The current session live-tails."
      headerExtra={(
        <div className="flex items-center gap-2">
          <Button size="sm" onClick={() => void handleRefresh()}>Refresh</Button>
          <Button size="sm" onClick={handleOpenFolder}>Open folder</Button>
          <Button size="sm" onClick={handleCopyPath} disabled={!selected}>Copy path</Button>
        </div>
      )}
    >
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[260px_minmax(0,1fr)]">
        <div className="flex max-h-72 flex-col overflow-y-auto rounded-control border border-secondary">
          {listError ? <p role="alert" className="p-3 text-body-sm text-error">Could not list log sessions. Refresh to try again.</p> : null}
          {sessions.length === 0 ? (
            !listError ? <p className="p-3 text-body-sm text-tertiary">No log sessions found.</p> : null
          ) : (
            sessions.map((session) => {
              const active = session.path === selected;
              return (
                <ListRow
                  key={session.path}
                  as="button"
                  selected={active}
                  onClick={() => { setSelected(session.path); userScrolledRef.current = false; }}
                >
                  <ListRow.Content>
                    <Label.md className="truncate">{session.fileName}</Label.md>
                    <Label.sm tone="muted" className="truncate">{formatBytes(session.sizeBytes)} · {new Date(session.modifiedAtMs).toLocaleString()}</Label.sm>
                  </ListRow.Content>
                  {session.isCurrent ? <ListRow.Trailing><Badge tone="success">live</Badge></ListRow.Trailing> : null}
                </ListRow>
              );
            })
          )}
        </div>
        <div className="flex min-h-72 flex-col gap-2">
          <SegmentedControl
            value={levelFilter}
            onValueChange={(next) => { if (typeof next === 'string' && next) setLevelFilter(next as typeof levelFilter); }}
            className="flex-wrap"
          >
            <SegmentedControl.Label value={'all' satisfies LogLevelFilter}>All</SegmentedControl.Label>
            <SegmentedControl.Label value={'INFO' satisfies LogLevelFilter}>Info</SegmentedControl.Label>
            <SegmentedControl.Label value={'WARN' satisfies LogLevelFilter}>Warn</SegmentedControl.Label>
            <SegmentedControl.Label value={'ERROR' satisfies LogLevelFilter}>Error</SegmentedControl.Label>
          </SegmentedControl>
          {tailError ? <p role="alert" className="text-body-sm text-error">Could not update live logs. Refresh to try again.</p> : null}
          <div
            ref={lineContainerRef}
            onScroll={handleScroll}
            className="h-72 overflow-y-auto rounded-control border border-secondary bg-secondary p-2 font-mono text-caption text-secondary"
          >
            {readError ? (
              <div role="alert" className="text-error">Could not read this log session. Refresh to try again.</div>
            ) : loading && filteredLines.length === 0 ? (
              <div className="text-tertiary">Loading…</div>
            ) : filteredLines.length === 0 ? (
              <div className="text-tertiary">No log lines.</div>
            ) : (
              filteredLines.map((line, index) => (
                <div key={`${index}-${line.length}`} className={lineColor(line)}>{line}</div>
              ))
            )}
          </div>
        </div>
      </div>
    </SectionShell>
  );
}
