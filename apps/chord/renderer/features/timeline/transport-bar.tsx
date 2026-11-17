// Playback transport, timecode readout, the tap tool toggle, and zoom
// controls. Every interaction goes through a store action — this component
// holds no playback or view state of its own beyond the timecode/clock
// display toggle.
import { useState } from 'react';
import {
  ChevronFirst,
  ChevronLast,
  Pause,
  Play,
  Plus,
  Repeat,
  SkipBack,
  SkipForward,
  StepBack,
  StepForward,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Slider, Toolbar, Field } from '@lumacast/ui';
import { nextCueStart, previousCueStart } from '../../../shared/cue-model';
import { useChordStore } from '../../store';
import { formatClock, formatTimecode } from '../../utils/format-time';
import { timelineEndMs } from '../../utils/timeline-end';

const ZOOM_MIN_PX_PER_SEC = 10;
const ZOOM_MAX_PX_PER_SEC = 800;
const ZOOM_WHEEL_FACTOR = 1.25;

export function TransportBar() {
  const playing = useChordStore((state) => state.playback.playing);
  const loop = useChordStore((state) => state.playback.loop);
  const timeMs = useChordStore((state) => state.playback.timeMs);
  const zoom = useChordStore((state) => state.timeline.zoom);
  const tool = useChordStore((state) => state.tool);
  const project = useChordStore((state) => state.document.project);
  const togglePlay = useChordStore((state) => state.togglePlay);
  const seek = useChordStore((state) => state.seek);
  const stepFrames = useChordStore((state) => state.stepFrames);
  const setLoop = useChordStore((state) => state.setLoop);
  const setTool = useChordStore((state) => state.setTool);
  const setTimelineView = useChordStore((state) => state.setTimelineView);
  const zoomBy = useChordStore((state) => state.zoomBy);
  const zoomToFit = useChordStore((state) => state.zoomToFit);
  const addCue = useChordStore((state) => state.addCue);

  const [showFrames, setShowFrames] = useState(false);

  const cues = project.cues;
  const fps = project.composition.fps;
  const totalMs = timelineEndMs(project);
  const currentLabel = showFrames ? formatTimecode(timeMs, fps) : formatClock(timeMs);
  const totalLabel = showFrames ? formatTimecode(totalMs, fps) : formatClock(totalMs);

  function goToPreviousCue() {
    seek(previousCueStart(cues, timeMs) ?? 0);
  }

  function goToNextCue() {
    const target = nextCueStart(cues, timeMs);
    if (target !== null) seek(target);
  }

  return (
    <div
      className="group flex h-9 shrink-0 items-center gap-1 border-b border-secondary bg-primary px-2"
      data-ui-region="transport-bar"
    >
      <Toolbar
        size="sm"
        label="Timeline transport"
        className="min-w-0 flex-1 shrink gap-1 px-0"
      >
        <Toolbar.Group label="Playback">
          <Toolbar.Button icon label="Previous cue" onClick={goToPreviousCue}><SkipBack /></Toolbar.Button>
          <Toolbar.Button icon label={playing ? 'Pause' : 'Play'} variant="success" pressed={playing} onClick={togglePlay}>
            {playing ? <Pause /> : <Play />}
          </Toolbar.Button>
          <Toolbar.Button icon label="Next cue" onClick={goToNextCue}><SkipForward /></Toolbar.Button>
          <Toolbar.Button icon label="Loop" pressed={loop} onClick={() => setLoop(!loop)}><Repeat /></Toolbar.Button>
        </Toolbar.Group>

        {/* Toolbar arrows rove to these controls; focus reveals them without
            adding four more Tab stops to the compact transport row. */}
        <Toolbar.Group
          label="Frame navigation"
          className="opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100"
        >
          <Toolbar.Button icon label="Go to start" onClick={() => seek(0)}><ChevronFirst /></Toolbar.Button>
          <Toolbar.Button icon label="Step back one frame" onClick={() => stepFrames(-1)}><StepBack /></Toolbar.Button>
          <Toolbar.Button icon label="Step forward one frame" onClick={() => stepFrames(1)}><StepForward /></Toolbar.Button>
          <Toolbar.Button icon label="Go to end" onClick={() => seek(totalMs)}><ChevronLast /></Toolbar.Button>
        </Toolbar.Group>

        <Toolbar.Button
          variant="ghost"
          size="xs"
          className="ml-1 shrink-0 tabular-nums"
          onClick={() => setShowFrames((current) => !current)}
          title="Toggle timecode / clock"
        >
          {currentLabel} / {totalLabel}
        </Toolbar.Button>

        <Toolbar.Button
          variant="ghost"
          pressed={tool === 'tap'}
          title="Tap tool — T, then M to mark"
          onClick={() => setTool(tool === 'tap' ? 'select' : 'tap')}
        >
          Tap
        </Toolbar.Button>
        {tool === 'tap' ? <span className="shrink-0 label-xs text-tertiary">Tap M to mark</span> : null}

        <Toolbar.Spacer />
        <Toolbar.Button icon label="Zoom out" onClick={() => zoomBy(1 / ZOOM_WHEEL_FACTOR)}><ZoomOut /></Toolbar.Button>
      </Toolbar>

      {/* Keep the range input between the two roving toolbars in DOM and Tab
          order. Its arrow/Home/End keys belong to the slider itself. */}
      <Field labelPlacement="hidden">
        <Field.Label>Zoom</Field.Label>
        <Slider
          size="sm"
          min={ZOOM_MIN_PX_PER_SEC}
          max={ZOOM_MAX_PX_PER_SEC}
          value={Math.min(ZOOM_MAX_PX_PER_SEC, Math.max(ZOOM_MIN_PX_PER_SEC, zoom))}
          valueText={`${Math.round(zoom)} pixels per second`}
          onValueChange={(value) => setTimelineView({ zoom: value })}
          className="w-24 shrink-0"
        />
      </Field>

      <Toolbar
        size="sm"
        label="Timeline zoom and cue actions"
        className="w-fit shrink-0 gap-1 px-0"
      >
        <Toolbar.Group label="Timeline zoom">
          <Toolbar.Button icon label="Zoom in" onClick={() => zoomBy(ZOOM_WHEEL_FACTOR)}><ZoomIn /></Toolbar.Button>
          <Toolbar.Button variant="ghost" onClick={zoomToFit}>Fit</Toolbar.Button>
        </Toolbar.Group>
        <Toolbar.Button onClick={() => addCue(timeMs)}>
          <Plus className="size-3.5" />
          Cue
        </Toolbar.Button>
      </Toolbar>
    </div>
  );
}
