import { Modal } from '@lumacast/ui';
import { DEFAULT_STREAM_APP_NAME, primaryShortcutLabel, type StreamPlatform } from '@lumacast/stream-model';

/** [action, key combination] rows shown in the Keyboard Shortcuts dialog. */
export function shortcutRows(platform: StreamPlatform): Array<[string, string]> {
  const modifier = platform === 'darwin' ? '⌘' : 'Ctrl';
  return [
    ['Settings', primaryShortcutLabel(platform, ',')],
    ['Undo', primaryShortcutLabel(platform, 'Z')],
    ['Redo', primaryShortcutLabel(platform, 'Z', true)],
    ['Copy Source', primaryShortcutLabel(platform, 'C')],
    ['Paste Source', primaryShortcutLabel(platform, 'V')],
    ['Delete Source', 'Delete'],
    ['Toggle Recording', 'Ctrl+Shift+R'],
    ['Fit Source to Screen', primaryShortcutLabel(platform, 'F')],
    ['Stretch Source to Screen', primaryShortcutLabel(platform, 'S')],
    ['Center Source', primaryShortcutLabel(platform, 'D')],
    ['Reset Transform', primaryShortcutLabel(platform, 'R')],
    ['Preserve Aspect Ratio', 'Shift + resize handle'],
    ['Crop Source', `${modifier} + resize handle`],
    ['Ignore Snapping', 'Alt + drag'],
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
