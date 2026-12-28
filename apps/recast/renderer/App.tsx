import { formatBytes } from '@lumacast/media-model';
import { Toaster, useToast } from '@lumacast/ui';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Choices, FileEdit } from '../shared/api';
import { ArchiveList } from './ArchiveList';
import { useAsk } from './AskDialog';
import { ConvertBar } from './ConvertBar';
import { DropOverlay } from './DropOverlay';
import { EmptyScreen } from './EmptyScreen';
import { FilesRow } from './FilesRow';
import { FormatsDialog } from './FormatsDialog';
import { sourceRatio } from './framing';
import { MoreOptions } from './MoreOptions';
import { ArchiveBar, DataBar, PdfBar } from './OtherBars';
import { createSession } from './session';
import { Stage } from './stage';
import { spokenStatus, statusOf, type StatusAction } from './status';
import { StatusBar } from './StatusBar';
import {
  blockedBy, blockWords, choicesOf, choose, chooseShape, clearShape, createStore, cropAll, editFile, exportCount, isExporting, isLocked, longestSideLimit, mirror,
  selectedItem, step, turn, usableItems, workKind,
} from './store';
import { TitleBar } from './TitleBar';
import { useColumnNames } from './use-column-names';
import { useWideWindow } from './use-media';
import { useSizes } from './use-sizes';

export function App() {
  const api = window.recast;
  const { ask, dialog } = useAsk();
  const { toast, dismiss } = useToast();
  const [store] = useState(() => createStore());
  const session = useMemo(() => createSession({
    store, api, ask,
    notify: ({ title, text, action }, onAction) => {
      const id = toast({ title, description: text, duration: action ? 12_000 : 8_000, action: action && onAction ? { label: action, onClick: onAction } : undefined });
      return () => dismiss(id);
    },
  }), [store, api, ask, toast, dismiss]);
  const state = useSyncExternalStore(store.subscribe, store.get);
  const [formatsOpen, setFormatsOpen] = useState(false);
  const wide = useWideWindow();

  useEffect(() => session.start(), [session]);
  useEffect(() => {
    const look = () => { if (!isExporting(store.get())) void session.recheck().catch(() => undefined); };
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, [session, store]);
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'o' || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (!document.querySelector('[role="dialog"], [role="alertdialog"]')) void session.open();
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [session]);

  useKeptFocus(state.run?.phase);
  const sizes = useSizes(state, api);
  // The size field then shows what the best quality comes to.
  useEffect(() => { if (sizes.overBest) store.set((now) => choose(now, { quality: 100 })); }, [sizes.overBest, store]);
  const columnNames = useColumnNames(state, api);
  const { items, run, archive, tools, reading } = state;
  const item = selectedItem(state);
  const kind = workKind(state);
  const choices = choicesOf(state);
  const locked = isLocked(state);
  const block = blockedBy(state, { tooSmall: sizes.smallest !== null, columnNames });
  const nameOf = (id: string) => items.find((entry) => entry.file.id === id)?.file.name ?? 'The file';
  const status = run && statusOf(run, { nameOf, sizeText: formatBytes, platform: api.platform, short: !wide, selected: state.selected });

  const change = (update: Partial<FileEdit>) => { if (item) store.set((now) => editFile(now, item.file.id, update)); };
  const pick = (update: Partial<Choices>) => store.set((now) => choose(now, update));
  const act = (action: StatusAction) => void ({
    stop: session.stop, back: session.back, show: session.showSaved, again: () => session.tryAgain(), folder: () => session.tryAgain(true), rest: session.exportRest,
  })[action]();

  const others = usableItems(state).filter((entry) => entry !== item).length;
  const unusable = !item || !!item.file.problem || !!item.opening;
  const barOff = usableItems(state).length === 0;
  const exporting = exportCount(state)?.count ?? 0;
  const common = { canExport: block === null, onChoose: pick, onExport: () => void session.export() };
  const convertChoices = choices?.kind === 'video' || choices?.kind === 'picture' || choices?.kind === 'sound' ? choices : null;
  const optionsShown = !run && state.optionsOpen && !barOff && !unusable && convertChoices !== null;
  const reason = block && blockWords(state, block, optionsShown);

  return <div className="flex h-screen min-h-0 flex-col overflow-hidden bg-primary text-primary">
    <TitleBar platform={api.platform} archive={archive} busy={isExporting(state)} reading={reading} onMenu={api.openMenu} onOpen={() => void session.open()} onArchive={() => void session.toggleArchive()} onFormats={() => setFormatsOpen(true)} />
    <main className="flex min-h-0 flex-1 flex-col">
      {items.length === 0 ? <EmptyScreen archive={archive} onOpen={() => void (archive ? session.add() : session.open())} />
        : archive ? <ArchiveList api={api} items={items} locked={isExporting(state) || (run !== null && !run.failed.length && !run.stopped)} onRemove={(id) => void session.remove(id)} />
          : <>
            {kind ? <FilesRow api={api} items={items} selected={state.selected} locked={locked} canAdd={!locked && !reading}
              onSelect={(id) => store.set((now) => ({ ...now, selected: id }))} onStep={(by) => store.set((now) => step(now, by))}
              onRemove={(id) => void session.remove(id)} onAdd={() => void session.add()} /> : null}
            <div className="min-h-0 flex-1">
              {item ? <Stage file={item.file} edit={item.edit} choices={choices ?? state.choices.archive} locked={locked} opening={!!item.opening}
                ratio={sourceRatio(item.shape, item.edit.rotation)} others={others} toolCheck={state.toolCheck}
                onEdit={change} onRatioCleared={() => store.set((now) => clearShape(now, item.file.id))} onProblemAction={session.solve} /> : null}
            </div>
          </>}
      {optionsShown && item && convertChoices
        ? <MoreOptions key={item.file.id} file={item.file} edit={item.edit} choices={convertChoices} tools={tools} count={items.length} videoRate={sizes.videoRate}
          sideLimit={longestSideLimit(state)} onEdit={change} onChoose={pick} /> : null}
    </main>
    {items.length === 0 || !kind || !choices ? null
      : run && status ? <StatusBar run={run} status={status} waiting={reading} onAction={act} />
        : choices.kind === 'archive' ? <ArchiveBar {...common} disabled={false} reading={reading} choices={choices} count={items.length} bytes={items.reduce((sum, entry) => sum + entry.file.bytes, 0)} onAdd={() => void session.add()} />
          : !item ? null
            : choices.kind === 'pdf' ? <PdfBar {...common} disabled={barOff} file={item.file} edit={item.edit} choices={choices} ghostscript={tools.ghostscript} bytes={sizes.total} exporting={exporting} reason={reason}
              onEdit={change} onInstall={() => session.install('ghostscript')} />
              : choices.kind === 'data' ? <DataBar {...common} disabled={barOff} file={item.file} edit={item.edit} choices={choices} exporting={exporting} reason={reason} onEdit={change} />
                : <ConvertBar {...common} disabled={barOff} file={item.file} choices={choices} tools={tools} shape={item.shape} gain={item.edit.gain ?? 0} count={usableItems(state).length} unusable={unusable} exporting={exporting} reason={reason}
                  sizes={sizes} optionsOpen={state.optionsOpen}
                  onShape={(shape) => store.set((now) => chooseShape(now, item.file.id, shape))} onTurn={() => store.set((now) => turn(now, item.file.id))}
                  onMirror={() => store.set((now) => mirror(now, item.file.id))} onCropAll={() => store.set(cropAll)} onGain={(gain) => change({ gain })}
                  onOptions={() => store.set((now) => ({ ...now, optionsOpen: !now.optionsOpen }))} />}
    <p className="sr-only" role="status">{spokenStatus(run, status)}</p>
    <FormatsDialog open={formatsOpen} tools={tools} checking={state.toolCheck === 'checking'} stillMissing={state.toolCheck === 'still-missing'} onClose={() => setFormatsOpen(false)} onInstall={session.install} onCheck={() => void session.checkTools()} />
    {dialog}
    <Toaster position="top-right" className={wide ? 'top-30 right-6' : 'top-30 right-4'} />
    <DropOverlay busy={isExporting(state)} />
  </div>;
}

/** The button that was pressed goes with its bar, and the keyboard would start over from the top. It moves to the new main button. */
function useKeptFocus(phase: string | undefined) {
  const last = useRef(phase);
  useEffect(() => {
    if (last.current === phase) return;
    last.current = phase;
    if (document.activeElement !== document.body) return;
    [...document.querySelectorAll<HTMLElement>('[role="toolbar"] button:not(:disabled)')].at(-1)?.focus();
  }, [phase]);
}
