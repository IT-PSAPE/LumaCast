import { keys } from '../shortcuts';

export type ShortcutRow = readonly [label: string, ...keys: string[]];

const K = keys;
/** The keys as a person looks them up. What they do is in `shortcuts.ts` and `use-commands.ts`. */
export const SHORTCUT_GROUPS: readonly { title: string; rows: readonly ShortcutRow[] }[] = [
  { title: 'Choose', rows: [
    ['Pick', 'P'], ['Reject', 'X'], ['Remove the flag', 'U'], ['Stars', '1 – 5'], ['No stars', '0'],
    ['Next and previous photo', '→', '←'], ['Add to the selection', K('shift+→'), K('shift+←')], ['Select all', K('mod+A')], ['Remove photos', K('delete')],
  ] },
  { title: 'View', rows: [
    ['Library or Edit', 'Enter'], ['Edit', 'E'], ['Grid or one photo', 'G'], ['Actual size', 'Z'], ['Fit', K('mod+0')],
    ['Move the photo', 'Space'], ['Before', '\\'], ['Clipping', 'J'],
  ] },
  { title: 'Edit', rows: [
    ['Undo', K('mod+Z')], ['Redo', K('mod+shift+Z')], ['Copy edits', K('mod+shift+C')], ['Paste edits', K('mod+shift+V')], ['Reset edits', K('mod+shift+R')],
    ['Crop', 'C'], ['Retouch', 'Q'], ['Masks', 'M'],
  ] },
  { title: 'Crop', rows: [['Swap width and height', 'X'], ['Lock the ratio', 'A'], ['Move the frame', 'Arrows'], ['Resize the frame', K('alt+Arrows')], ['Done', 'Enter']] },
  { title: 'Retouch and masks', rows: [['Smaller and larger brush', '[', ']'], ['Show the mask', 'O'], ['Delete the open one', K('delete')]] },
  { title: 'Photos', rows: [['Import photos', K('mod+I')], ['Import a folder', K('mod+shift+I')], ['Auto', K('mod+shift+A')], ['Export', K('mod+E')], ['Settings', K('mod+,')]] },
];
