import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLatest } from '@renderer/hooks/use-latest';
import type { LogReadResult, LogSessionSummary } from '@lumacast/protocol';
import { formatBytes, lineColor, VIEW_HEIGHT } from './observability-format';
import { Button, SegmentedControl, Select } from '@lumacast/ui';
import { castApi, guarded } from '@renderer/runtime/cast-gateway';

type LogLevelFilter = 'all' | 'INFO' | 'WARN' | 'ERROR';

export function LogsView() {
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

  function handleSelect(path: string) {
    setSelected(path);
    userScrolledRef.current = false;
  }

  function handleCopyPath() {
    if (selected) void guarded('Copy log path', () => castApi.writeClipboardText(selected));
  }

  function handleOpenFolder() {
    void guarded('Open log folder', () => castApi.obsOpenLogFolder());
  }

  return (
    <div className="flex flex-col gap-3">
      {/* On one row where there is room. Where there is none, the session takes the first row and the rest stays together. */}
      <div role="toolbar" aria-label="Logs" className="flex flex-wrap items-center gap-2">
        <Select size="sm" value={selected ?? ''} onValueChange={handleSelect} aria-label="Log session" placeholder="No log sessions" disabled={sessions.length === 0} className="w-full @3xl/observability:w-56">
          {sessions.map((session) => {
            const name = sessionName(session);
            return <Select.Option key={session.path} value={session.path} textValue={name} selectedLabel={name}>{name} · {formatBytes(session.sizeBytes)}</Select.Option>;
          })}
        </Select>
        <div className="flex flex-1 items-center gap-2">
          <SegmentedControl aria-label="Level" value={levelFilter} onValueChange={(next) => setLevelFilter(next as LogLevelFilter)}>
            <SegmentedControl.Label value={'all' satisfies LogLevelFilter}>All</SegmentedControl.Label>
            <SegmentedControl.Label value={'INFO' satisfies LogLevelFilter}>Info</SegmentedControl.Label>
            <SegmentedControl.Label value={'WARN' satisfies LogLevelFilter}>Warning</SegmentedControl.Label>
            <SegmentedControl.Label value={'ERROR' satisfies LogLevelFilter}>Error</SegmentedControl.Label>
          </SegmentedControl>
          <div className="ml-auto flex items-center gap-2">
            <Button size="sm" onClick={() => void handleRefresh()}>Refresh</Button>
            <Button size="sm" onClick={handleOpenFolder}>Open folder</Button>
            <Button size="sm" onClick={handleCopyPath} disabled={!selected}>Copy path</Button>
          </div>
        </div>
      </div>
      {listError ? <p role="alert" className="text-body-sm text-error">Could not list log sessions. Refresh to try again.</p> : null}
      {tailError ? <p role="alert" className="text-body-sm text-error">Could not update live logs. Refresh to try again.</p> : null}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Focus makes Ctrl+C and the arrow keys work on it. */}
      <div ref={lineContainerRef} onScroll={handleScroll} role="region" aria-label="Log" tabIndex={0}
        className={`${VIEW_HEIGHT} select-text overflow-y-auto rounded-container border border-secondary bg-secondary p-2 font-mono text-caption text-secondary`}
      >
        {readError ? (
          <div role="alert" className="text-error">Could not read this log session. Refresh to try again.</div>
        ) : loading && filteredLines.length === 0 ? (
          <div className="text-tertiary">Loading…</div>
        ) : filteredLines.length === 0 ? (
          <div className="text-tertiary">No log lines.</div>
        ) : (
          filteredLines.map((line, index) => (
            <div key={`${index}-${line.length}`} className={`whitespace-pre-wrap wrap-anywhere ${lineColor(line)}`}>{line}</div>
          ))
        )}
      </div>
    </div>
  );
}

function sessionName({ isCurrent, modifiedAtMs }: LogSessionSummary): string {
  return isCurrent ? 'This session' : new Date(modifiedAtMs).toLocaleString();
}
