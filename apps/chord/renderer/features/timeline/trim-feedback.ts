// Why a trim stopped short. `trimCue` silently clamps to the neighbouring cue,
// one frame of duration, or zero; the editor turns that into a visible,
// announced message so a refused drag or key press is never mistaken for a
// broken control.
import { useToast } from '@lumacast/ui';
import { quantizeToFrame, trimCue } from '../../../shared/cue-model';
import type { ChordCue, FrameRate } from '../../../shared/project';
import { announceTimeline } from './announcer';

// useToast exposes the shared imperative toast API without using React state.
// eslint-disable-next-line react-hooks/rules-of-hooks
const { toast } = useToast();

const TRIM_CLAMP_TOAST_ID = 'trim-clamped';

/** The reason `edge` of cue `id` cannot reach `desiredMs`, or null when it can. */
export function trimClampReason(
  cues: readonly ChordCue[],
  id: string,
  edge: 'start' | 'end',
  desiredMs: number,
  fps: FrameRate,
): string | null {
  const index = cues.findIndex((cue) => cue.id === id);
  const cue = cues[index];
  if (!cue) return null;
  const wanted = quantizeToFrame(desiredMs, fps);
  const after = trimCue(cues, id, edge, desiredMs, fps)[index];
  const actual = edge === 'start' ? after?.startMs : after?.endMs;
  if (actual === undefined || actual === null || Math.abs(actual - wanted) < 1e-6) return null;
  if (edge === 'end') return wanted > actual ? "Can't extend past next cue" : 'A cue must last at least one frame';
  return wanted > actual ? 'A cue must last at least one frame' : "Can't extend before 0:00";
}

/** Shows (one replaceable toast) and announces a trim refusal. */
export function reportTrimClamp(reason: string): void {
  toast({ id: TRIM_CLAMP_TOAST_ID, description: reason, tone: 'info', duration: 2500 });
  announceTimeline(reason);
}
