import { withContextMenu } from '@renderer/components/layout/with-context-menu';
import { Play } from '@phosphor-icons/react';
import { useRef } from 'react';
import type { Id } from '@lumacast/kernel';
import type { Automation } from '@lumacast/automation';
import { ContextMenu, MenuEntries, useContextMenuTrigger } from '@lumacast/ui';
import { RenameField, type RenameFieldHandle } from '../../components/form/rename-field';
import { Thumbnail } from '../../components/display/thumbnail';
import type { SelectionModifiers } from '@lumacast/selection';
import { useSessionLock } from '../../contexts/session/session-store';
import { FlowThumbnail } from './flow-thumbnail';

export interface AutomationCardProps {
  automation: Automation;
  isSelected: boolean;
  isResourceSelected?: boolean;
  runsOnStartup: boolean;
  onSelect: (id: Id | null) => void;
  onSelectionClick?: (id: Id, modifiers: SelectionModifiers) => boolean;
  onContextMenuTarget?: (id: Id) => void;
  onOpen: (id: Id) => void;
  onRunAutomation: (id: Id) => Promise<void>;
  onDeleteAutomation: (id: Id) => Promise<void>;
  onDuplicateAutomation: (id: Id) => Promise<unknown> | unknown;
  onToggleRunOnStartup: (id: Id) => Promise<void>;
  onRename: (next: string) => void;
}

export function AutomationCardBody({ automation, isSelected, isResourceSelected, runsOnStartup, onSelect, onSelectionClick, onContextMenuTarget, onOpen, onRunAutomation, onDeleteAutomation, onDuplicateAutomation, onToggleRunOnStartup, onRename }: AutomationCardProps) {
  const locked = useSessionLock('automation') !== null;
  const renameRef = useRef<RenameFieldHandle>(null);
  const { ref: triggerRef, ...triggerHandlers } = useContextMenuTrigger({ onDelete: () => { void handleDelete().catch(() => undefined); } });

  async function handleDelete() {
    // onDeleteAutomation → deleteAutomation rejects when the automation no longer exists
    // (#214), which a delete can race with a concurrent delete. mutatePatch has
    // already reported the failure, so absorb the rethrow here.
    await onDeleteAutomation(automation.id).catch(() => undefined);
  }

  function handleSelect(event: React.MouseEvent<HTMLDivElement>) {
    const modifiers = { shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey };
    if (onSelectionClick?.(automation.id, modifiers)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    onSelect(automation.id);
  }

  return (
    <>
      <div
        {...triggerHandlers}
        ref={triggerRef}
        onContextMenuCapture={() => onContextMenuTarget?.(automation.id)}
        onKeyDownCapture={(event) => {
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) onContextMenuTarget?.(automation.id);
        }}
        onTouchStartCapture={() => onContextMenuTarget?.(automation.id)}
        className="rounded-hairline focus-visible:ring-2 focus-visible:ring-brand"
      >
        <Thumbnail.Tile
          onClick={handleSelect}
          onDoubleClick={(event) => {
            if (event.shiftKey || event.metaKey || event.ctrlKey) return;
            onOpen(automation.id);
          }}
          selected={isSelected || Boolean(isResourceSelected)}
        >
          <Thumbnail.Body>
            <FlowThumbnail steps={automation.steps} />
          </Thumbnail.Body>
          <Thumbnail.Caption>
            <RenameField ref={renameRef} value={automation.name} onValueChange={onRename} className="text-label-sm" />
          </Thumbnail.Caption>
        </Thumbnail.Tile>
      </div>
      <ContextMenu.Portal>
        <ContextMenu.Menu>
          <ContextMenu.Item onSelect={() => onOpen(automation.id)}>Edit</ContextMenu.Item>
          <ContextMenu.Item onSelect={() => { renameRef.current?.startEditing(); }}>Rename</ContextMenu.Item>
          <ContextMenu.Item onSelect={() => { void onDuplicateAutomation(automation.id); }}>Duplicate</ContextMenu.Item>
          <ContextMenu.Item disabled={locked} onSelect={() => { void onRunAutomation(automation.id); }}>
            <span className="inline-flex items-center gap-1.5">
              <Play className="size-icon-md" />Run now
            </span>
          </ContextMenu.Item>
          <MenuEntries entries={[{
            id: 'run-on-startup',
            label: 'Run on startup',
            checked: runsOnStartup,
            onSelect: () => { void onToggleRunOnStartup(automation.id); },
          }]} />
          <ContextMenu.Separator />
          <ContextMenu.Item variant="destructive" onSelect={() => { void handleDelete().catch(() => undefined); }}>Delete</ContextMenu.Item>
        </ContextMenu.Menu>
      </ContextMenu.Portal>
    </>
  );
}

export const AutomationCard = withContextMenu(AutomationCardBody, 'AutomationCard', { memo: true });
