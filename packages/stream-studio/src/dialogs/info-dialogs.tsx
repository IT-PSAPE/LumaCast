import { Modal } from '@lumacast/ui';
import { DEFAULT_STREAM_APP_NAME, primaryShortcutLabel, type StreamPlatform } from '@lumacast/stream-model';

/** [action, key combination] rows shown in the Keyboard Shortcuts dialog. */
export function shortcutRows(platform: StreamPlatform): Array<[string, string]> {
  const shift = platform === 'darwin' ? '⇧' : 'Shift+';
  const modifier = platform === 'darwin' ? '⌘' : 'Ctrl';
  return [
    ['Settings', primaryShortcutLabel(platform, ',')],
    ['Undo', primaryShortcutLabel(platform, 'Z')],
    ['Redo', primaryShortcutLabel(platform, 'Z', true)],
    ['Copy Source', primaryShortcutLabel(platform, 'C')],
    ['Paste Source', primaryShortcutLabel(platform, 'V')],
    ['Delete Source', 'Delete'],
    ['Cut Preview Source', primaryShortcutLabel(platform, 'X')],
    ['Duplicate Source', primaryShortcutLabel(platform, 'D')],
    ['Group Sources', primaryShortcutLabel(platform, 'G')],
    ['Ungroup Sources', primaryShortcutLabel(platform, 'G', true)],
    ['Open Add Source in Sources', 'A'],
    ['Fit Source to Screen', `${shift}F`],
    ['Stretch Source to Screen', `${shift}S`],
    ['Center Source', `${shift}C`],
    ['Reset Transform', `${shift}R`],
    ['Preserve Aspect Ratio', 'Shift + resize handle'],
    ['Crop Source', `${modifier} + resize handle`],
    ['Reset Crop', `${modifier} + double-click resize handle`],
    ['Move on One Axis', 'Shift + drag'],
    ['Drag a Copy', `${modifier} + drag`],
    ['Ignore Snapping', 'Alt + drag'],
    ['Cancel Drag', 'Esc'],
    ['Move Source', 'Arrow keys (Shift = 10px)'],
    ['Resize Source', 'Alt + Arrow keys (Shift = 10px)'],
    ['Rename Scene', 'F2'],
    ['Remove Scene', 'Delete'],
    ['Reorder Scene', primaryShortcutLabel(platform, '↑ / ↓')],
  ];
}

export function ShortcutsDialog({ platform, onClose }: { platform: StreamPlatform; onClose: () => void }) {
  return <Modal open  className="scene-modal" onClose={onClose}><Modal.Header><Modal.Title>Keyboard Shortcuts</Modal.Title></Modal.Header>
    <dl className="settings-token-legend max-h-[60vh] overflow-y-auto p-4">
      {shortcutRows(platform).map(([action, keys]) => <div key={action} className="settings-token-row"><dt>{action}</dt><dd>{keys}</dd></div>)}
    </dl>
  </Modal>;
}

export function AboutDialog({ appName = DEFAULT_STREAM_APP_NAME, version, onClose }: { appName?: string; version?: string; onClose: () => void }) {
  return <Modal open  className="scene-modal" onClose={onClose}><Modal.Header><Modal.Title>About {appName}</Modal.Title></Modal.Header>
    <div className="scene-delete-copy">{appName}{version ? ` ${version}` : ''}</div>
  </Modal>;
}
