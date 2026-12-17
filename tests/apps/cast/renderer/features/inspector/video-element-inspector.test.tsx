import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Children, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SlideElement, VideoElementPayload } from '@lumacast/composition';

const mocks = vi.hoisted(() => ({
  elements: {
    selectedElement: null as SlideElement | null,
    elementPayloadDraft: null as unknown,
    setElementPayloadDraft: vi.fn(),
  },
}));

vi.mock('@renderer/contexts/canvas/canvas-context', () => ({
  useElements: () => mocks.elements,
}));

// See shape-element-inspector.test.tsx: the ui Select alone needs the workbench
// overlay stack, so only it is swapped for a native <select>.
vi.mock('@lumacast/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lumacast/ui')>();
  function SelectStub({ value, onValueChange, children, label }: { value: string; onValueChange: (value: string) => void; children?: ReactNode; label?: string }) {
    const options = Children.toArray(children).map((child) => (child as ReactElement<{ value: string; children: ReactNode }>).props);
    return (
      <select aria-label={label} value={value} onChange={(event) => onValueChange(event.target.value)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.children}
          </option>
        ))}
      </select>
    );
  }
  return { ...actual, Select: SelectStub };
});

import { VideoMediaSection, VideoPlaybackSection, VideoPreviewSection } from '@renderer/features/inspector/video-element-inspector';

function videoPayload(overrides: Partial<VideoElementPayload> = {}): VideoElementPayload {
  return { src: 'asset://clip.mp4', autoplay: false, loop: false, ...overrides };
}

function selectVideo(payload: VideoElementPayload) {
  mocks.elements.selectedElement = { id: 'el-1', slideId: 'slide-1', type: 'video' } as SlideElement;
  mocks.elements.elementPayloadDraft = payload;
}

// jsdom has no real media pipeline; the component's preview <video> calls
// .load() on mount (see the src-sync effect), which jsdom otherwise reports
// as "not implemented".
beforeEach(() => {
  HTMLMediaElement.prototype.load = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('VideoMediaSection fit', () => {
  it('defaults to contain when no fit is authored', () => {
    selectVideo(videoPayload());
    render(<VideoMediaSection />);
    expect(screen.getByRole('combobox')).toHaveValue('contain');
  });

  it('reflects an explicit authored fit', () => {
    selectVideo(videoPayload({ fit: 'cover' }));
    render(<VideoMediaSection />);
    expect(screen.getByRole('combobox')).toHaveValue('cover');
  });

  it('persists a new fit through setElementPayloadDraft', () => {
    selectVideo(videoPayload());
    render(<VideoMediaSection />);

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'fill' } });

    expect(mocks.elements.setElementPayloadDraft).toHaveBeenCalledTimes(1);
    const updater = mocks.elements.setElementPayloadDraft.mock.calls[0][0] as (current: VideoElementPayload) => VideoElementPayload;
    expect(updater(videoPayload())).toMatchObject({ fit: 'fill', src: 'asset://clip.mp4' });
  });
});

describe('VideoPlaybackSection', () => {
  it('writes the playback switches and speed through setElementPayloadDraft', () => {
    selectVideo(videoPayload());
    render(<VideoPlaybackSection />);

    fireEvent.click(screen.getByRole('checkbox', { name: 'Loop' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Mute' }));
    const speed = screen.getByRole('spinbutton');
    fireEvent.change(speed, { target: { value: '9' } });
    fireEvent.blur(speed);

    const patches = mocks.elements.setElementPayloadDraft.mock.calls.map(([updater]) => (updater as (current: VideoElementPayload) => VideoElementPayload)(videoPayload()));
    expect(patches[0]).toMatchObject({ loop: true });
    expect(patches[1]).toMatchObject({ muted: true });
    expect(patches[2]).toMatchObject({ playbackRate: 4 });
  });

  it('turns off the controls of a locked video', () => {
    selectVideo(videoPayload({ locked: true }));
    render(<><VideoMediaSection /><VideoPlaybackSection /></>);

    expect(screen.getByRole('checkbox', { name: 'Loop' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('spinbutton')).toBeDisabled();
    expect(screen.getByRole('combobox')).toBeDisabled();
  });
});

describe('VideoPreviewSection', () => {
  it('shows the video under a Preview title', () => {
    selectVideo(videoPayload());
    const { container } = render(<VideoPreviewSection />);

    expect(screen.getByText('Preview')).toBeInTheDocument();
    expect(container.querySelector('video')).toHaveAttribute('src', 'asset://clip.mp4');
  });
});
