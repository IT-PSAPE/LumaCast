import { Button, CaretLeft, CaretRight, Label } from '@lumacast/ui';
import type { LyricSlideLayouts } from './lyric-slide-preview';
import { ScenePreview } from './scene-preview';

interface LyricEditorPreviewProps {
  preview: LyricSlideLayouts['preview'];
  /** Position of the active slide, from 1. */
  slideNumber: number;
  slideCount: number;
  disabled?: boolean;
  onPrevious: () => void;
  onNext: () => void;
}

// 384 x 216 at 16:9; other slide shapes are scaled to fit inside it.
export function LyricEditorPreview({ preview, slideNumber, slideCount, disabled = false, onPrevious, onNext }: LyricEditorPreviewProps) {
  const scene = preview?.scene ?? null;
  const textBox = preview?.textBox ?? null;
  const wide = scene ? scene.width / scene.height >= 16 / 9 : true;
  return (
    <div className="flex flex-col gap-2 px-4 pb-1 pt-4">
      <div className="grid h-54 w-96 place-items-center overflow-hidden">
        <div
          data-testid="lyric-editor-preview-slide"
          className="relative max-h-full max-w-full"
          style={{ aspectRatio: scene ? `${scene.width} / ${scene.height}` : '16 / 9', ...(wide ? { width: '100%' } : { height: '100%' }) }}
        >
          <ScenePreview scene={scene} />
          {textBox ? (
            <div
              data-testid="lyric-editor-text-box"
              aria-hidden="true"
              className="pointer-events-none absolute border border-dashed border-warning"
              style={{ left: `${textBox.left}%`, top: `${textBox.top}%`, width: `${textBox.width}%`, height: `${textBox.height}%` }}
            />
          ) : null}
        </div>
      </div>
      <div className="flex h-6 items-center justify-between">
        <Label.sm tone="secondary">{`Slide ${slideNumber} of ${slideCount}`}</Label.sm>
        <div className="flex items-center gap-1">
          <Button.Icon label="Previous slide" variant="ghost" size="md" disabled={disabled || slideNumber <= 1} onClick={onPrevious}>
            <CaretLeft aria-hidden="true" />
          </Button.Icon>
          <Button.Icon label="Next slide" variant="ghost" size="md" disabled={disabled || slideNumber >= slideCount} onClick={onNext}>
            <CaretRight aria-hidden="true" />
          </Button.Icon>
        </div>
      </div>
    </div>
  );
}
