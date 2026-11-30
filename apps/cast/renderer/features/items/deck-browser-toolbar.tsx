import { List, SlidersHorizontal, SquaresFour } from '@phosphor-icons/react';
import { useState } from 'react';
import { SlideTimingModal } from './slide-timing-modal';
import { Button, DropdownMenu, Slider, Field } from '@lumacast/ui';
import { useNavigation } from '../../contexts/navigation-context';
import { useSlides } from '../../contexts/slide-context';
import { useDeckBrowser } from './deck-browser-context';
import { useLyricEditor } from './lyric-editor';
import { PlaylistTabItem } from './playlist-tab-item';
import type { PlaylistDeckSequenceItem } from './use-playlist-deck-sequence';
import { LyricBlankSlidesMenu } from './lyric-blank-slides-menu';

interface DeckBrowserToolbarProps {
  items: PlaylistDeckSequenceItem[];
  showPlaylistTabs: boolean;
}

export function DeckBrowserToolbar({ items, showPlaylistTabs }: DeckBrowserToolbarProps) {
  const [timingOpen, setTimingOpen] = useState(false);
  const { open: openLyricEditor } = useLyricEditor();
  const { createSlide, setLyricBlankSlides } = useSlides();
  const { currentItem, currentItemRef } = useNavigation();
  const { slideBrowserMode, setSlideBrowserMode, gridItemSize, gridSizeMin, gridSizeMax, gridSizeStep, setGridItemSize } = useDeckBrowser();

  const isGridMode = slideBrowserMode === 'grid';

  function handleAddSlide() {
    if (currentItem) void createSlide();
  }

  function handleOpenEditor() {
    if (currentItemRef?.type === 'lyric') openLyricEditor();
  }

  return (
    <header className="flex h-9 shrink-0 items-center gap-2 border-b border-secondary bg-surface-floating px-2">
        {/* Left: content info */}
        {showPlaylistTabs && (
          <div className="min-w-0 flex-1 overflow-x-auto overflow-y-hidden">
            <PlaylistTabItem items={items} />
          </div>
        )}

        {/* Right: toolbar controls */}
        <div className="ml-auto flex items-center gap-1.5">
          {/* Ordered by reach frequency: slide actions, size, then view. */}
          <DropdownMenu
            align="end"
            className="min-w-64"
            trigger={<Button.Icon label="View options" variant="default" size="md"><SlidersHorizontal className="size-icon-sm" /></Button.Icon>}
          >
            <DropdownMenu.Item label="Add slide" disabled={!currentItem} onSelect={handleAddSlide} />
            {currentItemRef?.type === 'lyric' && currentItem ? (
              <LyricBlankSlidesMenu
                mode={'blankSlideMode' in currentItem ? currentItem.blankSlideMode ?? 'none' : 'none'}
                onChange={(mode) => { void setLyricBlankSlides(mode).catch(() => undefined); }}
              />
            ) : null}
            <DropdownMenu.Item label="Open lyric editor" disabled={currentItemRef?.type !== 'lyric'} onSelect={handleOpenEditor} />
            <DropdownMenu.Item label="Slide timing" disabled={!currentItemRef} onSelect={() => setTimingOpen(true)} />
            {isGridMode && (
              <>
                <DropdownMenu.Separator />
                <DropdownMenu.Row label="Grid size">
                  <Field labelPlacement="inline">
                    <Field.Label>Size</Field.Label>
                    <Slider
                      value={gridItemSize}
                      min={gridSizeMin}
                      max={gridSizeMax}
                      step={gridSizeStep}
                      onValueChange={setGridItemSize}
                    >
                      <Slider.Value>{gridItemSize}</Slider.Value>
                    </Slider>
                  </Field>
                </DropdownMenu.Row>
              </>
            )}
            <DropdownMenu.Separator />
            <DropdownMenu.Item label="Grid" icon={<SquaresFour className="size-icon-sm" />} onSelect={() => setSlideBrowserMode('grid')} />
            <DropdownMenu.Item label="List" icon={<List className="size-icon-sm" />} onSelect={() => setSlideBrowserMode('list')} />
          </DropdownMenu>
        </div>
      <SlideTimingModal isOpen={timingOpen} onClose={() => setTimingOpen(false)} />
    </header>
  );
}
