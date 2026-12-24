/** Pick the frames an output needs from a canvas composed at the output's rate or faster. */
export interface OutputSlots {
  /** `rate` is what the canvas is composed at, `skipped` how many of its frames were missed before this one. */
  next: (rate: number, skipped: number) => { due: boolean; missed: number };
  /** Start counting again, after a pause. */
  reset: () => void;
}

export function createOutputSlots(frameRate: number): OutputSlots {
  let sourceRate: number | undefined;
  let phase = 0;
  return {
    reset: () => { sourceRate = undefined; phase = 0; },
    next(rate, skipped) {
      if (rate <= frameRate + 0.001) {
        sourceRate = rate;
        phase = 0;
        return { due: true, missed: skipped };
      }
      if (sourceRate !== rate) { sourceRate = rate; phase = 0; return { due: true, missed: 0 }; }
      // Missed source frames count only when an output frame was due in one of them.
      const ratio = frameRate / rate;
      const before = phase + skipped * ratio;
      const total = before + ratio;
      const missed = Math.floor(before + 1e-9);
      const due = Math.floor(total + 1e-9);
      phase = total - due;
      return { due: due !== missed, missed };
    },
  };
}
