import { useEffect, useRef, useState, type DragEvent } from 'react';
import { Files, FolderOpen, Info, Plus, ShieldCheck } from '@phosphor-icons/react';
import {
  Button, EmptyState, Label, Paragraph, ScrollArea, Title, WindowChrome, cn, useConfirm,
} from '@lumacast/ui';
import type { Mode } from '../shared/formats';
import { needsEdit, settingsFor, unavailable, type Workspace } from './model';
import { TaskWorkspace } from './TaskWorkspace';
import { ExportBar, Notice } from './ExportBar';
import { FileQueue } from './FileQueue';
import { FormatsDialog } from './FormatsDialog';
import { useWorkbench } from './useWorkbench';

import { CompactWorkspace, ToolPicker, WorkspaceSidebar, workspaceDescriptions, workspaceLabels, workspaceTask } from './Workspaces';

export function App() {
  const work = useWorkbench();
  const { mode, active, items, busy, pick } = work;
  const empty = items.length === 0;
  const [preparedWorkspace, setPreparedWorkspace] = useState<Workspace>();
  const [expandedId, setExpandedId] = useState<string>();
  const [filesOpen, setFilesOpen] = useState(false);
  const task = workspaceTask(work.workspace, mode);
  const prepared = preparedWorkspace === work.workspace;
  const title = empty && !prepared ? workspaceLabels[work.workspace] : task.title;
  const confirm = useConfirm();
  const [formatsOpen, setFormatsOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [focusAfterRemoval, setFocusAfterRemoval] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const formatButton = useRef<HTMLButtonElement>(null);
  const queueFocus = useRef(new Map<string, HTMLElement>());
  const inspector = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const dragDepth = useRef(0);
  const editable = mode === 'edit' && active && !unavailable(active.file, mode, work.configuration.tools);
  const previousView = useRef({ empty, workspace: work.workspace });

  useEffect(() => {
    if (previousView.current.empty && !empty && previousView.current.workspace === work.workspace
      && document.activeElement === document.body) viewport.current?.querySelector<HTMLElement>('h1')?.focus();
    previousView.current = { empty, workspace: work.workspace };
  }, [empty, work.workspace]);

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!formatsOpen && !document.querySelector('[role="alertdialog"]') && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'o') {
        event.preventDefault();
        void pick();
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [formatsOpen, pick]);

  useEffect(() => {
    if (!focusAfterRemoval) return;
    // The shared confirmation dialog restores focus as its closing animation ends.
    // Its old trigger may have been removed with the queue.
    let frame: number;
    function focusRemainingFile() {
      if (document.querySelector('[role="alertdialog"]')) {
        frame = requestAnimationFrame(focusRemainingFile);
        return;
      }
      (active && queueFocus.current.get(active.file.id) || addButton.current)?.focus();
      setFocusAfterRemoval(false);
    }
    frame = requestAnimationFrame(focusRemainingFile);
    return () => cancelAnimationFrame(frame);
  }, [active, focusAfterRemoval]);

  function switchMode(next: Mode) {
    if (empty) setPreparedWorkspace(work.workspace);
    if (next !== mode) {
      setExpandedId(undefined);
      setFilesOpen(false);
    }
    work.changeMode(next);
    viewport.current?.scrollTo({ top: 0 });
  }

  function switchWorkspace(next: Workspace) {
    if (next !== work.workspace) {
      setExpandedId(undefined);
      setFilesOpen(false);
      setPreparedWorkspace(undefined);
    }
    work.changeWorkspace(next);
    viewport.current?.scrollTo({ top: 0 });
  }

  function expandOptions(id: string | undefined) {
    if (id) work.select(id);
    setExpandedId(id);
  }

  function selectFile(id: string, review = false) {
    work.select(id);
    if (mode === 'archive' || busy) return;
    if (mode === 'convert') {
      if (!review) return;
      setExpandedId(id);
    } else if (mode === 'edit') {
      setFilesOpen(false);
    }
    requestAnimationFrame(() => {
      const region = mode === 'convert' ? viewport.current?.querySelector<HTMLElement>(`[data-file-options="${CSS.escape(id)}"]`)
        : inspector.current;
      const field = review && region?.querySelector<HTMLElement>('[aria-invalid="true"]:not([disabled])');
      const target = field || region;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'nearest' });
    });
  }

  async function removeFiles(ids: string[]) {
    const unsaved = work.items.filter((item) => ids.includes(item.file.id) && (Object.keys(item.drafts ?? {}) as Mode[]).some((tool) => {
      if (item.results?.[tool]?.state === 'done') return false;
      if (tool === 'edit') return !needsEdit(item);
      const original = settingsFor({ file: item.file }, tool);
      const draft = item.drafts?.[tool];
      return draft && original && Object.entries(draft).some(([field, value]) => value !== original[field as keyof typeof original]);
    }));
    if (unsaved.length) {
      const confirmed = await confirm({
        title: ids.length === 1 ? 'Remove this file?' : `Remove ${ids.length} files?`,
        description: `Removing ${unsaved.length === 1 ? unsaved[0].file.name : 'these files'} will discard unsaved settings. Original files stay on disk.`,
        confirmLabel: ids.length === 1 ? 'Remove file' : 'Remove files', cancelLabel: 'Keep files', tone: 'danger',
      });
      if (!confirmed) return;
    }
    await work.remove(ids);
    setFocusAfterRemoval(true);
  }

  function dragEnter(event: DragEvent) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    dragDepth.current++;
    setDragging(true);
  }
  function resetDrop() {
    dragDepth.current = 0;
    setDragging(false);
  }

  const queue = <FileQueue work={work} select={selectFile} expandedId={expandedId} onExpand={expandOptions}
    disclosure={editable ? { open: filesOpen, onChange: setFilesOpen } : undefined} remove={(ids) => void removeFiles(ids)}
    register={(id, element) => { if (element) queueFocus.current.set(id, element); else queueFocus.current.delete(id); }} />;

  return <div className="relative flex h-dvh flex-col overflow-hidden bg-primary text-primary"
    onDragEnter={dragEnter} onDragOver={(event) => {
      if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; }
    }} onDragLeave={() => { if (--dragDepth.current <= 0) resetDrop(); }}
    onDrop={(event) => { event.preventDefault(); resetDrop(); }}>
    <WindowChrome>
      <WindowChrome.Start draggable><WindowChrome.Title>Recast</WindowChrome.Title></WindowChrome.Start>
      <WindowChrome.End>
        <Button ref={formatButton} variant="ghost" size="sm" label="Supported formats" onClick={() => {
          formatButton.current?.focus(); setFormatsOpen(true);
        }}><Info aria-hidden="true" size={15} /> Formats</Button>
      </WindowChrome.End>
    </WindowChrome>

    <div className="flex min-h-0 flex-1">
      <WorkspaceSidebar work={work} change={switchWorkspace} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <main className="flex min-h-0 flex-1 flex-col">
      <div className={cn('shrink-0 border-b border-secondary', (empty || work.workspaceModes.length === 1) && 'only-compact-toolbar')}>
        <div className="workbench-width flex flex-wrap items-center gap-3 py-2">
          <CompactWorkspace work={work} change={switchWorkspace} />
          {!empty && <ToolPicker work={work} change={switchMode} />}
        </div>
      </div>
      <ScrollArea className="flex-1" aria-label="File workspace" viewportClassName="vertical-file-viewport" viewportRef={viewport}>
        <div className={cn('workbench-width workspace', empty && 'is-empty')}>
          <header className="workspace-header flex items-center justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-1">
              <Title.h1 tabIndex={-1} className="rounded-control outline-none focus-visible:ring-2 focus-visible:ring-focus-ring">{title}</Title.h1>
              {empty && <Paragraph.sm tone="secondary">{prepared ? task.description : workspaceDescriptions[work.workspace]}</Paragraph.sm>}
            </div>
            {empty ? <ToolPicker compact chosen={prepared} work={work} change={switchMode} /> : <Button ref={addButton} variant="outline" size="lg" className="shrink-0" loading={work.picking} disabled={busy}
              onClick={() => void pick()}><Plus size={16} aria-hidden="true" />Add files</Button>}
          </header>

          {empty ? <>
            <EmptyState.Root variant="dropzone" role="region" aria-labelledby="drop-title"
              className={cn('intake flex-none bg-secondary', dragging && 'border-brand bg-brand-soft')}>
              <EmptyState.Icon className="mb-1 grid size-12 place-items-center rounded-container bg-brand-soft text-brand">
                <Files size={27} aria-hidden="true" />
              </EmptyState.Icon>
              <EmptyState.Title id="drop-title" className="label-lg text-primary">{dragging ? 'Release to add files' : 'Drop files here'}</EmptyState.Title>
              {work.workspace !== 'all' && work.allItems.length > 0 && <EmptyState.Description>
                No {work.workspace === 'archive' ? 'other files' : workspaceLabels[work.workspace].toLowerCase() + (['audio', 'video', 'data'].includes(work.workspace) ? ' files' : '')} in this workspace yet.
              </EmptyState.Description>}
              <EmptyState.Action><Button ref={addButton} variant="primary" size="xl" loading={work.picking}
                onClick={() => void pick()}><FolderOpen size={17} aria-hidden="true" />Add files</Button></EmptyState.Action>
            </EmptyState.Root>
            <Paragraph.xs tone="secondary" className="flex items-center justify-center gap-1.5">
              <ShieldCheck size={15} aria-hidden="true" />Processed on your device. Originals stay intact.
            </Paragraph.xs>
            <Notice work={work} />
          </> : <TaskWorkspace work={work} queue={queue} inspector={inspector} />}

        </div>
      </ScrollArea>
    </main>
    {!empty && <ExportBar work={work} reviewInvalid={() => { if (work.invalid) selectFile(work.invalid.file.id, true); }} />}
      </div>
    </div>
    {dragging && !empty && <div className="pointer-events-none absolute inset-2 z-20 grid place-items-center rounded-container border-2 border-dashed border-brand bg-overlay-scrim">
      <Label.lg className="rounded-container bg-primary px-5 py-3" role="status">{busy ? 'Add files after this export' : 'Release to add files'}</Label.lg>
    </div>}
    <FormatsDialog open={formatsOpen} close={() => setFormatsOpen(false)} tools={work.configuration.tools} />
  </div>;
}
