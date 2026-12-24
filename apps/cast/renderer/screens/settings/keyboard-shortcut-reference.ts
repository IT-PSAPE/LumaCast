import { FILE_SHORTCUTS, SHORTCUTS, type FileCommandId, type ShortcutActionId } from '@lumacast/commands';

export interface ShortcutRow {
  label: string;
  keys: string;
  live?: boolean;
}

export interface ShortcutGroup {
  title: string;
  scope: string;
  rows: ShortcutRow[];
}

/** Cast commands use the same accelerators as keyboard dispatch and the application menu. */
export function shortcutReference(mac: boolean): ShortcutGroup[] {
  const mod = mac ? 'Cmd' : 'Ctrl';
  const alt = mac ? 'Option' : 'Alt';
  const primary = (keys: string) => keys.replaceAll('Mod+', `${mod}+`);
  const row = (label: string, keys: string, live = false): ShortcutRow => ({ label, keys: primary(keys), live });
  const command = (id: ShortcutActionId, label?: string, live = false): ShortcutRow => {
    const definition = SHORTCUTS.find((entry) => entry.id === id)!;
    return row(label ?? definition.label, mac ? definition.accelerator.mac : definition.accelerator.other, live);
  };
  const file = (id: FileCommandId, label?: string): ShortcutRow => {
    const definition = FILE_SHORTCUTS[id];
    return row(label ?? definition.label, definition.accelerator.replace('CmdOrCtrl', mod));
  };

  // The Show and Stream canvases give these keys the same meaning.
  const canvasDrags = (live = false): ShortcutRow[] => [
    row('Edit text / crop picture', 'Double-click', live),
    row('End crop', 'Enter / Escape'),
    row('Select with a box', 'Drag empty canvas'),
    row('Keep proportions', 'Shift+Drag side handle', live),
    row('Resize from center', `${alt}+Drag handle`, live),
    row('Rotate in 15° steps', 'Shift+Drag rotate handle', live),
    row('Crop image or video', 'Mod+Drag handle', live),
    row('Reset crop', 'Mod+Double-click handle', live),
    row('Move along one axis', 'Shift+Drag', live),
    row('Drag a copy', 'Mod+Drag', live),
    row('Ignore snapping', `${alt}+Drag`, live),
    row('Cancel drag', 'Escape'),
  ];

  return [
    { title: 'Navigation', scope: 'Anywhere in LumaCast', rows: [
      command('openSettings', 'Open Settings'), command('openShortcuts', 'Open Shortcuts'),
      command('openCommandPalette', 'Open command palette'), command('toggleAssistant', 'Open or close Assistant'),
      command('focusNextPanel', 'Cycle panel focus'),
      row('Move between controls', 'Tab / Shift+Tab'),
      ...['Show', 'Stream', 'Edit', 'Themes', 'Overlay', 'Stage', 'Automations'].map((page, index) =>
        row(`Open ${page}`, `Mod+${index + 1}`)),
      row('Reload workbench', 'Mod+R'), row('Force reload workbench', 'Mod+Shift+R'),
    ] },
    { title: 'Files', scope: 'Show and Cast editors', rows: [
      file('file.reviewFile'), file('file.newPresentation'), file('file.newLyric'),
      file('file.newPlaylist'), file('file.newSeparator'), file('file.newSlide'),
      file('file.exportCurrentItem', 'Export current item or Deck selection'), file('file.exportWorkspace'),
    ] },
    { title: 'Editing', scope: 'Focused selection or editor draft', rows: [
      command('copySelection'), command('cutSelection'), command('pasteSelection'),
      command('duplicateSelection'), command('globalUndo', 'Undo'), command('globalRedo', 'Redo'),
      row('Select all', 'Mod+A'), command('clearSelection', 'Clear selection'),
      command('deleteSelected', 'Delete selection'),
    ] },
    { title: 'Stage message', scope: 'Focused message bar', rows: [
      row('Send', 'Enter', true), row('New line', 'Shift+Enter'), row('Close and keep the text', 'Escape'),
    ] },
    { title: 'Show playback', scope: 'Click a slide or focus the slide browser. Arrows change live output when the selected slide is live.', rows: [
      row('Previous / next slide', 'Left Arrow / Right Arrow', true),
      command('activateSlide', 'Activate slide by number', true),
      command('takeSlide', 'Take selected slide', true),
      command('setSlideBrowserMode', 'Grid / list'),
      command('clearAllLayers', 'Clear all layers and stop audio', true),
    ] },
    { title: 'Lists and bins', scope: 'Focused list or asset bin', rows: [
      row('Browse adjacent playlist items', 'Page Up / Page Down'),
      row('Browse editor lists', 'Up Arrow / Down Arrow'),
      row('Rename row', 'F2'), row('Toggle row selection', 'Shift+Space'),
      row('Open row menu', 'Shift+F10 / Menu'),
      row('Focus asset bin search', 'Mod+F'), row('Import into media bin', 'Mod+I'),
    ] },
    { title: 'Canvas objects', scope: 'Focused editor canvas', rows: [
      row('Previous / next object', 'Page Up / Page Down'),
      row('First / last object', 'Home / End'), row('Select object', 'Enter / Space'),
      row('Toggle object selection', 'Shift+Space'),
      row('Edit selected text / crop selected picture', 'Mod+Enter'),
      row('Move selection', 'Arrow keys'), row('Resize selection', `${alt}+Arrow keys`),
      row('Move by 10 px', 'Shift+Arrow keys'),
      row('Resize by 10 px', `${alt}+Shift+Arrow keys`),
      command('groupSelection', 'Group objects'), command('ungroupSelection', 'Ungroup objects'),
      row('Insert text / shape', 'T / R'), row('Pick image / video', 'I / V'),
      ...canvasDrags(),
    ] },
    { title: 'Layers', scope: 'Focused layer row', rows: [
      row('Rename layer', 'F2'), row('Lock / unlock layer', 'L'), row('Hide / show layer', 'H'),
      row('Move backward / forward', '[ / ]'), row('Send to back / front', 'Shift+[ / Shift+]'),
    ] },
    { title: 'Editor drafts', scope: 'Cast editors and Automations', rows: [
      file('file.save', 'Save editor draft'),
    ] },
    { title: 'Lyrics and inline text', scope: 'Focused text editor or lyric blocks', rows: [
      row('Save lyric / commit inline text', 'Mod+Enter'), row('Find in lyrics', 'Mod+F'),
      row('Next / previous match', 'Enter / Shift+Enter'), row('Redo lyric edits', 'Mod+Y'),
      row('Move selected lyric blocks', 'Up Arrow / Down Arrow'),
      row('Bold / italic / underline in inline text', 'Mod+B / Mod+I / Mod+U'),
    ] },
    { title: 'Media playback', scope: 'Focused audio or video transport', rows: [
      row('Play / pause', 'Space', true), row('Seek 5 seconds', 'Left Arrow / Right Arrow', true),
      row('Toggle loop', 'L', true), row('Toggle mute', 'U', true),
      row('Add marker in the transport or bin', 'M'),
    ] },
    { title: 'Timers', scope: 'Focused timer row', rows: [
      row('Start / pause eligible timer', 'Space', true), row('Rename timer', 'F2'),
    ] },
    { title: 'Stream workspace', scope: 'Stream page and focused monitors', rows: [
      row('Live / Edit layout', `${alt}+1 / ${alt}+2`),
      { ...file('file.newScene', 'New scene'), live: true }, file('file.newPlaylist', 'New playlist'),
      row('Search Stream library', 'Mod+F'),
      row('Transition focused Preview to Program', 'Mod+Enter', true),
      row('Play / pause focused media', 'Space', true),
    ] },
    { title: 'Stream scenes and sources', scope: 'Focused Stream list or source canvas · Edits can go live with Studio off', rows: [
      row('Move list focus', 'Up Arrow / Down Arrow'), row('Rename row', 'F2'),
      row('Choose scene (live with Studio off)', 'Enter', true), row('Duplicate selection', 'Mod+D', true), row('Select all', 'Mod+A'),
      row('Clear source selection', 'Escape'), row('Add source in source list', 'A'),
      row('Extend source selection', 'Shift+Up Arrow / Shift+Down Arrow'),
      row('Copy sources', 'Mod+C'), row('Cut sources', 'Mod+X'), row('Paste sources', 'Mod+V', true),
      row('Delete selected sources', 'Delete', true), row('Delete library source from all scenes', 'Delete', true),
      row('Group / ungroup sources', 'Mod+G / Mod+Shift+G', true),
      row('Reorder sibling sources', 'Mod+Up Arrow / Mod+Down Arrow', true),
    ] },
    { title: 'Stream source canvas', scope: 'Editable source canvas · Changes can go live with Studio off', rows: [
      row('Previous / next source', 'Page Up / Page Down'), row('First / last source', 'Home / End'),
      row('Edit selected text / crop selected picture', 'Enter', true),
      row('Move selection', 'Arrow keys', true), row('Resize selection', `${alt}+Arrow keys`, true),
      row('Move by 10 px', 'Shift+Arrow keys', true), row('Resize by 10 px', `${alt}+Shift+Arrow keys`, true),
      row('Fit / stretch source', 'Shift+F / Shift+S', true), row('Center source', 'Shift+C', true),
      row('Reset source transform', 'Shift+R', true),
      ...canvasDrags(true),
    ] },
    { title: 'Stream history', scope: 'Stream workspace', rows: [
      command('globalUndo', 'Undo'), command('globalRedo', 'Redo'), row('Redo', 'Mod+Y'),
    ] },
    { title: 'Automation flow', scope: 'Focused flow canvas', rows: [
      row('Add step', 'A'), row('Focus trigger', 'T'), row('Fit flow to view', 'F'),
      row('Duplicate step', 'Mod+D'), row('Remove step or path', 'Delete / Backspace'),
      row('Clear selection', 'Escape'),
    ] },
    { title: 'Focused controls', scope: 'Sortable rows, panels and dialogs', rows: [
      row('Choose row', 'Enter'), row('Pick up / drop row', 'Space'),
      row('Move picked-up row', 'Arrow keys'), row('Cancel move or close menu', 'Escape'),
      row('Resize focused divider', 'Arrow keys'), row('Resize divider faster', 'Shift+Arrow keys'),
      row('Divider minimum / maximum', 'Home / End'), row('Toggle collapsible pane', 'Enter'),
      row('Navigate command palette', 'Up Arrow / Down Arrow'),
      row('Open palette result', 'Enter'), row('Send assistant message', 'Enter'),
      row('Add message line', 'Shift+Enter'), row('Stop assistant generation', 'Escape'),
    ] },
  ];
}

export function filterShortcutGroups(groups: ShortcutGroup[], query: string): ShortcutGroup[] {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return groups;
  return groups.flatMap((group) => {
    const rows = group.rows.filter((row) => {
      const aliases = row.keys.replaceAll('Cmd', 'Command').replaceAll('Ctrl', 'Control').replaceAll('Option', 'Alt');
      const searchable = `${group.title} ${group.scope} ${row.label} ${row.keys} ${aliases} ${row.live ? 'live' : ''}`.toLowerCase();
      return terms.every((term) => searchable.includes(term));
    });
    return rows.length ? [{ ...group, rows }] : [];
  });
}
