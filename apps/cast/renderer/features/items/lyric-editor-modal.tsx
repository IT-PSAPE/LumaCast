import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLatest } from '@renderer/hooks/use-latest';
import { Badge, Banner, Button, Label, Modal, ScrollArea, useConfirm } from '@lumacast/ui';
import type { LyricBlankSlideMode } from '@lumacast/composition';
import { LYRIC_SAVE_CONFLICT_MESSAGE } from '@lumacast/protocol';
import DocEditor, { type DocEditorHandle, type LyricDocument } from '../../components/form/doc-editor';
import { isEditorComposition, isEditorMod } from '../../components/form/doc-keyboard';
import { useNavigationActions } from '../../contexts/navigation-context';
import { useOpenProject } from '../../contexts/use-project-switch';
import { useProjectContent } from '../../contexts/use-project-content';
import { useMediaProxyMap } from '../../hooks/use-media-proxy-map';
import { LyricEditorPreview } from './lyric-editor-preview';
import { LyricEditorSettings } from './lyric-editor-settings';
import { createPreviewKit, useLyricSlideLayouts } from './lyric-slide-preview';
import {
  blankSlideCount,
  blocksChanged,
  buildLyricSaveInput,
  destructiveLyricChanges,
  hasLyricText,
  NEW_LYRIC_TITLE,
  storeLinesPerSlide,
  useLyricEditorOpening,
  type LyricEditorMode,
} from './use-lyric-editor-document';

interface LyricEditorModalProps {
  mode: LyricEditorMode;
  onClose: () => void;
}

function describeCount(slides: number, blanks: number): string {
  const base = `${slides} ${slides === 1 ? 'slide' : 'slides'}`;
  return blanks > 0 ? `${base}, ${blanks} blank` : base;
}

// Mounted fresh on every opening (see LyricEditorProvider), so nothing leaks from one song to the next.
export function LyricEditorModal({ mode, onClose }: LyricEditorModalProps) {
  const { saveLyric } = useNavigationActions();
  const { lyricsById, lyricThemesById, liveSlidesById, liveSlideElementsBySlideId } = useProjectContent();
  const proxyMediaBySource = useMediaProxyMap();
  const confirm = useConfirm();
  const opening = useLyricEditorOpening(mode);
  const isNew = opening.lyricId === null;
  const project = useOpenProject();
  const [openedOn] = useState(project);
  const isOtherProject = project !== openedOn;
  const isMissing = isOtherProject || (opening.lyricId !== null && !lyricsById.has(opening.lyricId));

  const editorRef = useRef<DocEditorHandle>(null);
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const saveInProgress = useRef(false);
  // State, not refs: the dialog's content mounts after this component does.
  const [bodyElement, setBodyElement] = useState<HTMLDivElement | null>(null);
  const [footerElement, setFooterElement] = useState<HTMLDivElement | null>(null);
  const [name, setName] = useState(opening.title);
  const [themeId, setThemeId] = useState(opening.themeId);
  const [blankSlideMode, setBlankSlideMode] = useState<LyricBlankSlideMode>(opening.blankSlideMode);
  const [playlistId, setPlaylistId] = useState('');
  const [position, setPosition] = useState('');
  const [doc, setDoc] = useState<LyricDocument>({ blocks: opening.blocks, linesPerSlide: opening.linesPerSlide });
  const [activeId, setActiveId] = useState<string | null>(opening.blocks[0]?.id ?? null);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<'failed' | 'conflict' | null>(null);

  const [now] = useState(() => new Date().toISOString());
  const theme = themeId ? lyricThemesById.get(themeId) ?? null : null;
  const kit = useMemo(() => createPreviewKit({
    storedSlidesById: liveSlidesById,
    storedElementsBySlideId: liveSlideElementsBySlideId,
    presentThemeId: opening.themeId || null,
    theme,
    now,
  }), [liveSlidesById, liveSlideElementsBySlideId, opening.themeId, theme, now]);
  const { tooLongIds, preview } = useLyricSlideLayouts({ blocks: doc.blocks, activeId, kit, proxyMediaBySource });

  const activeIndex = Math.max(0, doc.blocks.findIndex((block) => block.id === activeId));
  const tooLongCount = tooLongIds.size;
  const blankCount = blankSlideCount(blankSlideMode);

  const canSave = !isSaving && !isMissing && error !== 'conflict' && (!isNew || hasLyricText(doc.blocks));
  const isDirty = name !== opening.title
    || themeId !== opening.themeId
    || blankSlideMode !== opening.blankSlideMode
    || playlistId !== ''
    || (isNew ? hasLyricText(doc.blocks) : blocksChanged(opening.blocks, doc.blocks));

  useEffect(() => {
    // After the dialog has taken focus, so a song can be pasted straight away.
    const handle = setTimeout(() => editorRef.current?.focus(), 0);
    return () => clearTimeout(handle);
  }, []);

  const requestClose = useCallback(async () => {
    if (isSaving) return;
    if (isDirty) {
      const discard = await confirm({ title: 'Discard changes?', confirmLabel: 'Discard', tone: 'danger' });
      if (!discard) return;
    }
    onClose();
  }, [confirm, isDirty, isSaving, onClose]);

  async function save() {
    if (!canSave || saveInProgress.current) return;
    saveInProgress.current = true;
    try {
      const { removed, richTextReplaced } = destructiveLyricChanges(opening, doc.blocks);
      if (removed || richTextReplaced) {
        const details = [
          removed ? `${removed} stored ${removed === 1 ? 'slide will' : 'slides will'} be removed, including any notes, media and custom formatting.` : '',
          richTextReplaced ? `${richTextReplaced} ${richTextReplaced === 1 ? 'slide will' : 'slides will'} lose rich text formatting.` : '',
        ].filter(Boolean).join(' ');
        if (!await confirm({ title: 'Save changes to these slides?', description: details, confirmLabel: 'Save', tone: 'danger' })) return;
      }
      setError(null);
      setIsSaving(true);
      await saveLyric(buildLyricSaveInput(opening, { name, themeId, blankSlideMode, playlistId, position }, doc.blocks));
    } catch (cause) {
      setIsSaving(false);
      setError(cause instanceof Error && cause.message.includes(LYRIC_SAVE_CONFLICT_MESSAGE) ? 'conflict' : 'failed');
      return;
    } finally {
      saveInProgress.current = false;
    }
    storeLinesPerSlide(doc.linesPerSlide);
    onClose();
  }

  // Saving turns every control off, which drops keyboard focus: after a failure Return tries again.
  useEffect(() => {
    if (error === 'failed') saveButtonRef.current?.focus();
  }, [error]);

  // Cmd/Ctrl+Return saves from anywhere in the dialog's body and footer.
  const saveRef = useLatest(() => { if (canSave) void save(); });
  const canSaveRef = useLatest(canSave);
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || isEditorComposition(event) || event.key !== 'Enter' || !isEditorMod(event)) return;
      event.preventDefault();
      if (event.repeat || !canSaveRef.current) return;
      saveRef.current();
    }
    const targets = [bodyElement, footerElement];
    for (const target of targets) target?.addEventListener('keydown', handleKeyDown);
    return () => { for (const target of targets) target?.removeEventListener('keydown', handleKeyDown); };
  }, [bodyElement, canSaveRef, footerElement, saveRef]);

  function goToSlide(index: number) {
    const block = doc.blocks[index];
    if (block) editorRef.current?.activateBlock(block.id);
  }

  function goToNextTooLong() {
    const ordered = doc.blocks.map((block) => block.id).filter((id) => tooLongIds.has(id));
    const after = ordered.find((id) => doc.blocks.findIndex((block) => block.id === id) > activeIndex);
    const target = after ?? ordered[0];
    if (target) editorRef.current?.activateBlock(target);
  }

  const handleChange = useCallback((next: LyricDocument) => setDoc(next), []);
  const editor = useMemo(() => (
    <DocEditor
      ref={editorRef}
      className="min-h-0 flex-1"
      initialBlocks={opening.blocks}
      initialLinesPerSlide={opening.linesPerSlide}
      onChange={handleChange}
      onActiveBlockChange={setActiveId}
      tooLongIds={tooLongIds}
      disabled={isSaving}
    />
  ), [handleChange, isSaving, opening.blocks, opening.linesPerSlide, tooLongIds]);

  return (
    <Modal
      open
      onClose={() => void requestClose()}
      closeDisabled={isSaving}
      size="lg"
      className="h-[min(var(--spacing-overlay-height-lg),92vh)]"
    >
      <Modal.Header><Modal.Title>{isNew ? 'New lyric' : 'Edit lyric'}</Modal.Title></Modal.Header>
      <div ref={setBodyElement} data-ui-region="lyric-editor-modal" className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          {editor}
          {error || isMissing ? (
            <div className="shrink-0 p-2">
              <Banner tone="error" size="sm">
                <Banner.Icon />
                <Banner.Content>
                  <Banner.Title>{isOtherProject ? 'The project changed' : isMissing ? 'Lyric deleted elsewhere' : error === 'conflict' ? 'Lyric changed elsewhere' : 'Could not save the lyrics'}</Banner.Title>
                  <Banner.Description>{isMissing || error === 'conflict' ? 'Your edits are still here. Copy them before closing the editor.' : 'Nothing is lost. Save again to retry.'}</Banner.Description>
                </Banner.Content>
                {error === 'failed' && !isMissing ? <Banner.Dismiss label="Dismiss" onClick={() => setError(null)} /> : null}
              </Banner>
            </div>
          ) : null}
        </div>
        <ScrollArea className="w-104 shrink-0 border-l border-primary">
          <LyricEditorPreview
            preview={preview}
            slideNumber={activeIndex + 1}
            slideCount={doc.blocks.length}
            disabled={isSaving}
            onPrevious={() => goToSlide(activeIndex - 1)}
            onNext={() => goToSlide(activeIndex + 1)}
          />
          <LyricEditorSettings
            isNew={isNew}
            disabled={isSaving}
            name={name}
            namePlaceholder={opening.title || NEW_LYRIC_TITLE}
            onNameChange={setName}
            themeId={themeId}
            onThemeChange={setThemeId}
            linesPerSlide={doc.linesPerSlide}
            onLinesPerSlideChange={(lines) => editorRef.current?.setLinesPerSlide(lines)}
            blankSlideMode={blankSlideMode}
            onBlankSlideModeChange={setBlankSlideMode}
            playlistId={playlistId}
            onPlaylistChange={(next) => { setPlaylistId(next); setPosition(''); }}
            position={position}
            onPositionChange={setPosition}
          />
        </ScrollArea>
      </div>
      <Modal.Footer>
        <div ref={setFooterElement} className="flex w-full items-center gap-2">
          <Label.sm tone="muted">{isSaving ? 'Saving lyrics…' : describeCount(doc.blocks.length, blankCount)}</Label.sm>
          {tooLongCount > 0 && !isSaving ? (
            <Button variant="ghost" size="sm" className="h-auto rounded-hairline p-0 hover:bg-transparent" onClick={goToNextTooLong}>
              <Badge tone="warning" variant="soft" size="md">{`${tooLongCount} too long`}</Badge>
            </Button>
          ) : null}
          <div className="flex-1" />
          <Button variant="ghost" onClick={() => void requestClose()} disabled={isSaving}>Cancel</Button>
          <Button ref={saveButtonRef} variant="primary" onClick={() => void save()} disabled={!canSave} loading={isSaving}>Save</Button>
        </div>
      </Modal.Footer>
    </Modal>
  );
}
