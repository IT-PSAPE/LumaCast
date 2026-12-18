import { FILE_SHORTCUTS, SHORTCUTS, type ShortcutActionId } from '@lumacast/commands';
import { castApi } from '@renderer/runtime/cast-gateway';

type ShortcutRow = [label: string, keys: string];

function ShortcutGroup({ title, rows }: { title: string; rows: ShortcutRow[] }) {
  return (
    <section aria-label={title} className="min-w-0">
      <h3 className="mb-2 text-label-sm font-semibold text-primary">{title}</h3>
      <dl className="divide-y divide-secondary">
        {rows.map(([label, keys]) => (
          <div key={label} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1.5 text-body-sm">
            <dt className="text-secondary">{label}</dt>
            <dd><kbd className="inline-block rounded-control border border-secondary bg-secondary px-2 py-0.5 font-sans text-caption font-medium text-primary">{keys}</kbd></dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function KeyboardShortcutsPanel() {
  const mac = castApi.platform === 'darwin';
  const primary = mac ? 'Cmd' : 'Ctrl';
  function shortcut(id: ShortcutActionId, label?: string): ShortcutRow {
    const definition = SHORTCUTS.find(entry => entry.id === id)!;
    return [label ?? definition.label, mac ? definition.accelerator.mac : definition.accelerator.other];
  }
  const fileRows = Object.values(FILE_SHORTCUTS).map(({ label, accelerator }): ShortcutRow =>
    [label, accelerator.replace('CmdOrCtrl', primary)]);

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-label-md font-semibold text-primary">Keyboard shortcuts</h2>
        <p className="mt-1 text-body-sm text-secondary">Use these in Show and the editors. Text fields, dialogs and focused controls keep their own keys.</p>
      </div>
      <div className="grid gap-x-10 gap-y-6 [grid-template-columns:repeat(auto-fit,minmax(min(100%,22rem),1fr))]">
        <ShortcutGroup title="File" rows={[...fileRows, ['Settings', `${primary}+,`]]} />
        <ShortcutGroup title="Show" rows={[
          shortcut('openCommandPalette'), shortcut('setSlideBrowserMode', 'Grid / list'),
          shortcut('takeSlide'), shortcut('activateSlide', 'Activate slide by number'),
          shortcut('nudgeOrGoPrev', 'Previous slide'), shortcut('nudgeOrGoNext', 'Next slide'),
          shortcut('clearAllLayers', 'Clear all layers and stop audio'), ['Add marker in Audio', 'M'],
        ]} />
        <ShortcutGroup title="Editing" rows={[
          shortcut('copySelection'), shortcut('cutSelection'), shortcut('pasteSelection'),
          shortcut('duplicateSelection'), shortcut('deleteSelected', 'Delete selection or slide'),
          shortcut('undo'), shortcut('redo'), ['Select all', `${primary}+A`], shortcut('clearSelection'),
        ]} />
        <ShortcutGroup title="Canvas" rows={[
          shortcut('groupSelection'), shortcut('ungroupSelection'),
          ['Previous / next element', 'Page Up / Page Down'], ['First / last element', 'Home / End'],
          ['Toggle selection', 'Shift+Space'], ['Move selection', 'Arrow keys'],
          ['Resize selection', `${mac ? 'Option' : 'Alt'}+Arrow keys`], ['Move or resize by 10 px', 'Hold Shift'],
        ]} />
        <ShortcutGroup title="Playlist rows" rows={[
          ['Pick up or drop', 'Space / Enter'], ['Move row', 'Up / Down'], ['Cancel move', 'Escape'],
        ]} />
        <ShortcutGroup title="Panel dividers" rows={[
          ['Resize panel', 'Arrow keys'], ['Minimum / maximum', 'Home / End'], ['Reset size', 'Enter'],
        ]} />
      </div>
    </div>
  );
}
