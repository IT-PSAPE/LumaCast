import { Gear } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { useLatest } from '@renderer/hooks/use-latest';
import { Button, useConfirm, Modal } from '@lumacast/ui';
import type { LyricBlankSlideMode } from '@lumacast/composition';
import DocEditor, { type Block } from '../../components/form/doc-editor';
import { useNavigation } from '../../contexts/navigation-context';
import { useLyricEditorSave } from './use-lyric-editor-document';
import { useLyricLayoutConfig, loadMeasureFont } from './lyric-layout-config';
import { groupBlocksForSlides } from './lyric-slide-grouping';
import { LyricLayoutConfigDialog } from './lyric-layout-config-dialog';
import { LyricBlankSlidesField } from './lyric-blank-slides-menu';

interface LyricEditorModalProps {
  isOpen: boolean;
  onClose: () => void;
}

function blocksEqual(left: Block[], right: Block[]): boolean {
  return left.length === right.length
    && left.every((block, index) => block.id === right[index].id && block.content === right[index].content);
}

export function LyricEditorModal({ isOpen, onClose }: LyricEditorModalProps) {
  const { currentItem, currentItemRef } = useNavigation();
  const { config, updateConfig } = useLyricLayoutConfig();
  const { initialBlocks, saveBlocks, isSaving } = useLyricEditorSave({ isOpen, onClose, config });
  const confirm = useConfirm();
  const [isConfigOpen, setIsConfigOpen] = useState(false);
  const [sessionBlocks, setSessionBlocks] = useState<Block[]>([]);
  const [editorBlocks, setEditorBlocks] = useState<Block[]>([]);
  const [editorEpoch, setEditorEpoch] = useState(0);
  const [hasAppliedGrouping, setHasAppliedGrouping] = useState(false);
  const [prePreviewBlocks, setPrePreviewBlocks] = useState<Block[] | null>(null);
  const blocksRef = useRef<Block[]>([]);
  const sessionBlocksRef = useRef<Block[]>([]);
  const [blankSlideMode, setBlankSlideMode] = useState<LyricBlankSlideMode>('none');
  const sessionBlankSlideModeRef = useRef<LyricBlankSlideMode>('none');

  // Session reset happens when the modal opens, reading the values current at
  // that moment rather than re-running as they change.
  const openingStateRef = useLatest({ initialBlocks, currentItem });
  useEffect(() => {
    if (!isOpen) return;
    const { initialBlocks, currentItem } = openingStateRef.current;
    setSessionBlocks(initialBlocks);
    const mode = currentItem && 'blankSlideMode' in currentItem ? currentItem.blankSlideMode ?? 'none' : 'none';
    setBlankSlideMode(mode);
    sessionBlankSlideModeRef.current = mode;
  }, [isOpen, openingStateRef]);

  useEffect(() => {
    sessionBlocksRef.current = sessionBlocks;
    blocksRef.current = sessionBlocks;
    setEditorBlocks(sessionBlocks);
    setEditorEpoch((n) => n + 1);
    setHasAppliedGrouping(false);
    setPrePreviewBlocks(null);
  }, [sessionBlocks]);

  useEffect(() => {
    if (!isOpen) return;
    if (!currentItemRef || currentItemRef.type !== 'lyric') onClose();
  }, [isOpen, currentItemRef, onClose]);

  if (!isOpen || currentItemRef?.type !== 'lyric') return null;

  function handleChange(blocks: Block[]) {
    blocksRef.current = blocks;
  }

  function isDirty() {
    return blankSlideMode !== sessionBlankSlideModeRef.current
      || !blocksEqual(blocksRef.current, sessionBlocksRef.current);
  }

  async function requestClose() {
    if (isDirty()) {
      const discard = await confirm({
        title: 'Discard changes?',
        confirmLabel: 'Discard',
        tone: 'danger',
      });
      if (!discard) return;
    }
    onClose();
  }

  function handleSave() {
    void saveBlocks(blocksRef.current, { skipGrouping: hasAppliedGrouping, blankSlideMode });
  }

  async function handlePreview() {
    await loadMeasureFont(config);
    const grouped = groupBlocksForSlides(blocksRef.current, { config });
    setPrePreviewBlocks(blocksRef.current);
    blocksRef.current = grouped;
    setEditorBlocks(grouped);
    setEditorEpoch((n) => n + 1);
    setHasAppliedGrouping(true);
  }

  function handleRevert() {
    if (!prePreviewBlocks) return;
    blocksRef.current = prePreviewBlocks;
    setEditorBlocks(prePreviewBlocks);
    setEditorEpoch((n) => n + 1);
    setHasAppliedGrouping(false);
    setPrePreviewBlocks(null);
  }

  return (
    <>
      <Modal
        open
        onClose={() => void requestClose()}

        size="lg"
        className="h-full max-w-4xl"
      ><Modal.Header><Modal.Title>Lyric editor</Modal.Title></Modal.Header>
        <div data-ui-region="lyric-editor-modal" className="min-h-0 flex-1 flex flex-col overflow-auto bg-surface-floating">
          <div className="flex shrink-0 items-end justify-between gap-2 border-b border-secondary px-4 py-2">
            <fieldset disabled={isSaving} className="max-w-56 flex-1">
              <LyricBlankSlidesField value={blankSlideMode} onChange={setBlankSlideMode} />
            </fieldset>
            <Button.Icon label="Layout settings" variant="ghost" onClick={() => setIsConfigOpen(true)}>
              <Gear />
            </Button.Icon>
          </div>
          <div className="min-h-0 flex-1">
            <DocEditor key={editorEpoch} initialBlocks={editorBlocks} onChange={handleChange} />
          </div>
        </div>
              <Modal.Footer>{(
          <div className="flex w-full items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {prePreviewBlocks !== null && (
                <Button variant="ghost" onClick={handleRevert} disabled={isSaving}>Revert</Button>
              )}
              <Button variant="default" onClick={() => void handlePreview()} disabled={isSaving}>Preview</Button>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="ghost" onClick={() => void requestClose()} disabled={isSaving}>Cancel</Button>
              <Button variant="primary" onClick={handleSave} disabled={isSaving}>Save</Button>
            </div>
          </div>
        )}</Modal.Footer>
      </Modal>

      <LyricLayoutConfigDialog
        isOpen={isConfigOpen}
        onClose={() => setIsConfigOpen(false)}
        config={config}
        onSave={updateConfig}
      />
    </>
  );
}
