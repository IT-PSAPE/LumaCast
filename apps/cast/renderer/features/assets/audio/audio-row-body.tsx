import { withContextMenu } from '@renderer/components/layout/with-context-menu';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useBinScrollRoot } from '@renderer/components/layout/bin-shell';
import { useMediaDerivative } from '../../../hooks/use-media-derivative';
import { useElementActions } from '../../../contexts/canvas/canvas-context';
import { useContextMenuTrigger, ContextMenu, Label, ListRow, useConfirm } from '@lumacast/ui';
import { MediaAssetIcon } from '../../../components/display/entity-icon';
import type { AudioRowProps } from './audio-bin-types';
import { handleCollectionItemShortcut, isCollectionContextMenuShortcut } from '@renderer/utils/collection-shortcuts';

export function AudioRowBody(props: AudioRowProps) {
  const { asset, isActive, onArm } = props;
  const [visible, setVisible] = useState(false);
  const rowRef = useRef<HTMLElement | null>(null);
  const scrollRootRef = useBinScrollRoot();
  const { asset: resolvedAsset, displaySrc, status } = useMediaDerivative(asset, visible);
  const { deleteMedia } = useElementActions();
  const confirm = useConfirm();
  const { ref: triggerRef, ...triggerHandlers } = useContextMenuTrigger({ onDelete: () => { void handleDelete().catch(() => undefined); } });

  const setRowHostRef = useCallback((node: HTMLElement | null) => {
    rowRef.current = node;
    triggerRef(node);
  }, [triggerRef]);

  useEffect(() => {
    const host = rowRef.current;
    if (!host) return;

    const mountObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setVisible(true);
      },
      { root: scrollRootRef?.current ?? null, rootMargin: '240px' },
    );
    const releaseObserver = new IntersectionObserver(
      (entries) => {
        if (entries.every((entry) => !entry.isIntersecting)) setVisible(false);
      },
      { root: scrollRootRef?.current ?? null, rootMargin: '1200px' },
    );

    mountObserver.observe(host);
    releaseObserver.observe(host);

    return () => {
      mountObserver.disconnect();
      releaseObserver.disconnect();
    };
  }, [scrollRootRef]);

  async function handleDelete() {
    if (props.onDeleteResource) {
      await props.onDeleteResource(asset.id);
      return;
    }
    const ok = await confirm({
      title: `Delete "${asset.name}"?`,
      description: 'This audio will be permanently removed.',
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (ok) await deleteMedia(asset.id);
  }

  function handleArm(event: React.MouseEvent<HTMLElement>) {
    const modifiers = { shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey };
    const selectionOnly = props.onSelectionClick?.(asset.id, modifiers) ?? false;
    if (selectionOnly) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    onArm(asset.id);
  }

  return (
    <>
      <ListRow
        selected={isActive || Boolean(props.isResourceSelected)}
        onClick={handleArm}
        surfaceRef={setRowHostRef}
        surfaceProps={{
          ...triggerHandlers,
          'data-shortcut-id': asset.id,
          onKeyDown: (event) => {
            if (!handleCollectionItemShortcut(event, { onToggle: () => { props.onSelectionClick?.(asset.id, { ctrlKey: true }); } })) {
              triggerHandlers.onKeyDown(event);
            }
          },
          onContextMenuCapture: () => props.onContextMenuTarget?.(asset.id),
          onKeyDownCapture: (event) => {
            if (isCollectionContextMenuShortcut(event)) props.onContextMenuTarget?.(asset.id);
          },
          onTouchStartCapture: () => props.onContextMenuTarget?.(asset.id),
        }}
      >
        <ListRow.Leading>
          {displaySrc ? (
            <img src={displaySrc} alt="" className="size-6 rounded-control object-cover" />
          ) : (
            <MediaAssetIcon
              asset={resolvedAsset}
              className={status === 'generating' || status === 'uploading' ? 'shrink-0 animate-pulse' : 'shrink-0'}
            />
          )}
        </ListRow.Leading>
        <ListRow.Content><Label.md>{asset.name}</Label.md></ListRow.Content>
      </ListRow>
      <ContextMenu.Portal>
        <ContextMenu.Menu>
          <ContextMenu.Item variant="destructive" onSelect={() => { void handleDelete().catch(() => undefined); }}>Delete</ContextMenu.Item>
        </ContextMenu.Menu>
      </ContextMenu.Portal>
    </>
  );
}

export const AudioRow = withContextMenu(AudioRowBody, 'AudioRow');
