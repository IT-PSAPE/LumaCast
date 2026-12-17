import { useCallback, useEffect, useRef, useState } from 'react';
import { EXPORT_CANCELLED_MESSAGE, type Configuration, type ExportRequest, type Intake, type Settings } from '../shared/api';
import { outputFormats, type Mode } from '../shared/formats';
import { hasQuality, invalidSettings } from './OutputSettings';
import { choicesFor, errorMessage, initialArchive, needsEdit, settingsFor, unavailable, type QueueItem, type QueueResult, type Workspace } from './model';

interface Notice {
  text: string;
  tone: 'success' | 'warning' | 'error';
  outputId?: string;
  viewAll?: true;
}

interface Progress {
  current: number;
  total: number;
  name: string;
  stopping: boolean;
}

interface Batch {
  stopping: boolean;
  queuedIntakes: Intake[];
}

interface WorkspaceView {
  mode?: Mode;
  selected?: string;
  archive?: Settings;
}

const tools: readonly Mode[] = ['convert', 'compress', 'edit', 'archive'];

function otherFilesMessage(files: Intake['files'], workspace: Workspace): string | undefined {
  if (workspace === 'all') return undefined;
  const other = files.filter((file) => file.category !== workspace).length;
  if (other) return `${other} ${other === 1 ? 'file of another type is' : 'files of other types are'} in All files.`;
}

function withDraft(item: QueueItem, mode: Mode, settings: Settings): QueueItem {
  return { ...item, drafts: { ...item.drafts, [mode]: settings }, results: { ...item.results, [mode]: undefined } };
}

function transferOutputSettings(draft: Settings, source: QueueItem, settings: Settings, mode: Mode): Settings {
  const copyQuality = hasQuality(source.file, settings.format) || (source.file.category === 'pdf' && mode === 'compress');
  return { ...draft, format: settings.format, quality: copyQuality ? settings.quality : draft.quality };
}

export function useWorkbench() {
  const [workspace, setWorkspace] = useState<Workspace>('all');
  const workspaceRef = useRef<Workspace>('all');
  const [views, setViews] = useState<Partial<Record<Workspace, WorkspaceView>>>({});
  const [allItems, setItems] = useState<QueueItem[]>([]);
  const [configuration, setConfiguration] = useState<Configuration>({ tools: { media: false, ghostscript: false }, outputFolder: '' });
  const [picking, setPicking] = useState(false);
  const [progress, setProgress] = useState<Progress>();
  const [notice, setNotice] = useState<Notice>();
  const activeRun = useRef<Batch | undefined>(undefined);
  const dialogOrRemoval = useRef(false);
  const view = views[workspace];
  const workspaceModes = workspace === 'all' ? tools : tools.filter((mode) => outputFormats(workspace, mode).length > 0);
  const mode = view?.mode ?? workspaceModes[0];
  const archive = view?.archive ?? initialArchive;
  const items = workspace === 'all' ? allItems : allItems.filter(({ file }) => file.category === workspace);
  const workspaceCounts: Record<Workspace, number> = { all: allItems.length, image: 0, video: 0, audio: 0, pdf: 0, data: 0, archive: 0 };
  for (const { file } of allItems) workspaceCounts[file.category]++;
  const eligible = items.filter(({ file }) => !unavailable(file, mode, configuration.tools));
  const active = items.find(({ file }) => file.id === view?.selected) ?? eligible[0] ?? items[0];
  const settings = mode === 'archive' ? archive : active && settingsFor(active, mode);
  const included = eligible.filter((item) => !item.excluded);
  const edits = mode === 'edit' ? included.filter((item) => !needsEdit(item)) : included;
  const zip = mode === 'archive' && archive.format === 'zip';
  // Every member of a ZIP refers to the same output, which changes when membership changes.
  const scope = JSON.stringify([configuration.outputFolder, mode === 'archive' ? archive.format : null,
    zip ? included.map(({ file }) => file.id) : null]);
  function resultFor(item: QueueItem) {
    if (zip) {
      const current = item.zipResults?.[workspace];
      return current?.scope === scope ? current : Object.values(item.zipResults ?? {}).find((result) => result?.scope === scope);
    }
    const result = item.results?.[mode];
    return result?.scope === scope ? result : undefined;
  }
  const pending = edits.filter((item) => resultFor(item)?.state !== 'done');
  const repeat = edits.length > 0 && pending.length === 0;
  const targets = zip || repeat ? edits : pending;
  const invalid = mode !== 'archive' ? targets.find((item) => {
    const draft = settingsFor(item, mode);
    return draft && invalidSettings(item, mode, draft);
  }) : undefined;
  function applicableFor(source: QueueItem, sourceSettings = settingsFor(source, mode)) {
    if (mode === 'archive' || !sourceSettings) return [];
    return included.filter((item) => {
      if (item.file.id === source.file.id || item.file.category !== source.file.category) return false;
      const draft = settingsFor(item, mode);
      if (!draft || !choicesFor(item.file, mode).includes(sourceSettings.format)) return false;
      const next = transferOutputSettings(draft, source, sourceSettings, mode);
      if (mode === 'convert' && invalidSettings(item, mode, next)) return false;
      return draft.format !== next.format || draft.quality !== next.quality;
    });
  }
  const applicable = active ? applicableFor(active) : [];

  const append = useCallback((files: Intake['files']) => {
    if (files.length) setItems((previous) => [...previous, ...files.map((file) => ({ file }))]);
  }, []);

  const accept = useCallback((intake: Intake) => {
    if (activeRun.current) {
      activeRun.current.queuedIntakes.push(intake);
      return;
    }
    append(intake.files);
    const other = otherFilesMessage(intake.files, workspaceRef.current);
    if (intake.errors.length || other) setNotice({
      tone: intake.errors.length ? 'error' : 'success',
      text: [...intake.errors, other].filter(Boolean).join(' '),
      viewAll: other ? true : undefined,
    });
    else if (intake.files.length) setNotice(undefined);
  }, [append]);

  useEffect(() => {
    let mounted = true;
    void window.recast.configuration().then(
      (config) => { if (mounted) setConfiguration(config); },
      (error: unknown) => { if (mounted) setNotice({ tone: 'error', text: errorMessage(error) }); },
    );
    const unsubscribe = window.recast.onDroppedFiles(accept);
    return () => { mounted = false; unsubscribe(); };
  }, [accept]);

  const pick = useCallback(async () => {
    if (activeRun.current || dialogOrRemoval.current) return;
    dialogOrRemoval.current = true;
    setPicking(true);
    try { accept(await window.recast.pickFiles(workspace === 'all' ? undefined : workspace)); }
    catch (error) { setNotice({ tone: 'error', text: errorMessage(error) }); }
    finally { dialogOrRemoval.current = false; setPicking(false); }
  }, [accept, workspace]);

  function changeWorkspace(next: Workspace) {
    if (activeRun.current || dialogOrRemoval.current || next === workspace) return;
    workspaceRef.current = next;
    setWorkspace(next);
    setNotice(undefined);
  }

  function updateView(patch: WorkspaceView) {
    setViews((previous) => ({ ...previous, [workspace]: { ...previous[workspace], ...patch } }));
  }

  function select(id: string | undefined) {
    if (id === undefined || items.some(({ file }) => file.id === id)) updateView({ selected: id });
  }

  function changeMode(next: Mode) {
    if (activeRun.current || next === mode || !workspaceModes.includes(next)) return;
    updateView({ mode: next });
    setNotice(undefined);
    if (active && unavailable(active.file, next, configuration.tools)) {
      const compatible = items.find(({ file }) => !unavailable(file, next, configuration.tools));
      if (compatible) select(compatible.file.id);
    }
  }

  function changeSettings(next: Settings, id = active?.file.id) {
    if (activeRun.current) return;
    // A later edit supersedes the last bulk-settings acknowledgement.
    setNotice((previous) => previous?.tone === 'success' && !previous.outputId && !previous.viewAll ? undefined : previous);
    if (mode === 'archive') updateView({ archive: next });
    else if (id && items.some((item) => item.file.id === id)) setItems((previous) => previous.map((item) => item.file.id === id ? withDraft(item, mode, next) : item));
  }

  function applyFrom(source: QueueItem) {
    if (activeRun.current) return;
    const sourceSettings = settingsFor(source, mode);
    if (!sourceSettings) return;
    const ids = new Set(applicableFor(source, sourceSettings).map(({ file }) => file.id));
    if (!ids.size) return;
    setItems((previous) => previous.map((item) => {
      const draft = settingsFor(item, mode);
      return ids.has(item.file.id) && draft ? withDraft(item, mode, transferOutputSettings(draft, source, sourceSettings, mode)) : item;
    }));
    setNotice({ tone: 'success', text: `Applied output settings to ${ids.size} other ${ids.size === 1 ? 'file' : 'files'}.` });
  }

  function applyToOthers() {
    if (active) applyFrom(active);
  }

  function toggleIncluded(id: string) {
    if (activeRun.current || !eligible.some(({ file }) => file.id === id)) return;
    setItems((previous) => previous.map((item) => item.file.id === id ? { ...item, excluded: !item.excluded } : item));
  }

  function setAllIncluded(include: boolean) {
    if (activeRun.current) return;
    const ids = new Set(eligible.map(({ file }) => file.id));
    setItems((previous) => previous.map((item) => ids.has(item.file.id) ? { ...item, excluded: !include } : item));
  }

  async function remove(ids: string[]) {
    if (activeRun.current || dialogOrRemoval.current || !ids.length) return;
    const requested = new Set(ids);
    const removed = new Set(items.filter(({ file }) => requested.has(file.id)).map(({ file }) => file.id));
    if (!removed.size) return;
    dialogOrRemoval.current = true;
    try {
      await window.recast.removeFiles([...removed]);
      setItems((previous) => previous.filter(({ file }) => !removed.has(file.id)));
      if (active && removed.has(active.file.id)) {
        const remaining = items.filter(({ file }) => !removed.has(file.id));
        const position = items.indexOf(active);
        select((items.slice(position).find(({ file }) => !removed.has(file.id)) ?? remaining.at(-1))?.file.id);
      }
      if (items.every(({ file }) => removed.has(file.id))) setNotice(undefined);
    } catch (error) { setNotice({ tone: 'error', text: errorMessage(error) }); }
    finally { dialogOrRemoval.current = false; }
  }

  async function chooseFolder() {
    if (activeRun.current || dialogOrRemoval.current) return;
    dialogOrRemoval.current = true;
    try {
      const outputFolder = await window.recast.chooseFolder();
      if (outputFolder) setConfiguration((previous) => ({ ...previous, outputFolder }));
    } catch (error) { setNotice({ tone: 'error', text: errorMessage(error) }); }
    finally { dialogOrRemoval.current = false; }
  }

  async function reveal(id: string) {
    try { await window.recast.reveal(id); }
    catch (error) { setNotice({ tone: 'error', text: errorMessage(error) }); }
  }

  async function cancel() {
    const batch = activeRun.current;
    if (!batch || batch.stopping) return;
    batch.stopping = true;
    setProgress((previous) => previous && { ...previous, stopping: true });
    try { await window.recast.cancelExport(); }
    catch (error) { setNotice({ tone: 'error', text: errorMessage(error) }); }
  }

  async function run() {
    if (activeRun.current || dialogOrRemoval.current || invalid || !targets.length || !configuration.outputFolder) return;
    const batch: Batch = { stopping: false, queuedIntakes: [] };
    activeRun.current = batch;
    setNotice(undefined);
    const jobs: { name: string; request: ExportRequest }[] = zip
      ? [{ name: `ZIP archive (${targets.length} ${targets.length === 1 ? 'file' : 'files'})`,
        request: { ids: targets.map(({ file }) => file.id), mode, settings: archive } }]
      : targets.flatMap((item) => {
        const draft = mode === 'archive' ? archive : settingsFor(item, mode);
        return draft ? [{ name: item.file.name, request: { ids: [item.file.id], mode, settings: draft } }] : [];
      });
    let saved = 0;
    let failed = 0;
    let completed = 0;
    let outputId: string | undefined;
    try {
      for (const [index, { name, request }] of jobs.entries()) {
        if (batch.stopping) break;
        const ids = new Set(request.ids);
        const previousResults = new Map(targets.filter((item) => ids.has(item.file.id))
          .map((item) => [item.file.id, zip ? item.zipResults?.[workspace] : item.results?.[mode]]));
        const update = (getResult: (item: QueueItem) => QueueResult | undefined) => {
          setItems((previous) => previous.map((item) => {
            if (!ids.has(item.file.id)) return item;
            const result = getResult(item);
            return zip ? { ...item, zipResults: { ...item.zipResults, [workspace]: result } }
              : { ...item, results: { ...item.results, [mode]: result } };
          }));
        };
        setProgress({ current: index + 1, total: jobs.length, name, stopping: false });
        update(() => ({ mode, scope, state: 'working' }));
        try {
          const outputs = await window.recast.exportFiles(request);
          update(() => ({ mode, scope, state: 'done', outputs }));
          saved += outputs.length;
          outputId ??= outputs[0]?.id;
        } catch (error) {
          const message = errorMessage(error);
          if (message === EXPORT_CANCELLED_MESSAGE) {
            batch.stopping = true;
            update((item) => previousResults.get(item.file.id));
            break;
          }
          update(() => ({ mode, scope, state: 'error', message }));
          failed++;
        }
        completed++;
      }
      const stopped = batch.stopping && completed < jobs.length;
      const intake = batch.queuedIntakes.flatMap(({ files }) => files);
      const errors = batch.queuedIntakes.flatMap(({ errors }) => errors);
      append(intake);
      const parts = [];
      if (stopped) parts.push('Export stopped.');
      if (saved || (!failed && !stopped)) parts.push(`${saved} ${saved === 1 ? 'file' : 'files'} saved.`);
      if (failed) parts.push(`${failed} ${failed === 1 ? 'export' : 'exports'} failed. Review the file queue to retry.`);
      if (intake.length) parts.push(`${intake.length} ${intake.length === 1 ? 'file added' : 'files added'} to the queue.`);
      const other = otherFilesMessage(intake, workspace);
      if (other) parts.push(other);
      parts.push(...errors);
      setNotice({ tone: failed || errors.length ? 'error' : stopped ? 'warning' : 'success', text: parts.join(' '), outputId, viewAll: other ? true : undefined });
    } finally {
      activeRun.current = undefined;
      setProgress(undefined);
    }
  }

  return {
    workspace, changeWorkspace, workspaceModes, allItems, workspaceCounts,
    mode, changeMode, items, active, select, settings, changeSettings, archive, configuration, picking, pick, remove,
    toggleIncluded, setAllIncluded, eligible, included, targets, invalid, repeat, applicable, applicableFor, applyToOthers, applyFrom, chooseFolder,
    reveal, notice, dismissNotice: () => setNotice(undefined), progress, busy: !!progress, cancel, run, resultFor,
  };
}
