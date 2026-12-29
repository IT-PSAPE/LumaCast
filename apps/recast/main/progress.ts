const settleSeconds = 8;
const knownAfter = 3000;
const sendEvery = 250;

/** Progress over a whole export, with a time left that moves smoothly instead of following every change of speed. */
export class ExportProgress {
  private done = 0;
  /** Of the files being worked on, by their place in the export. */
  private readonly current = new Map<number, number>();
  private shown = 0;
  private secondsLeft?: number;
  private readonly started: number;
  private estimated: number;
  private sent = -Infinity;

  constructor(
    private readonly total: number,
    private readonly send: (fraction: number, secondsLeft?: number) => void,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.started = this.estimated = now();
  }

  /** `fraction` of the file at `place`. */
  update(place: number, weight: number, fraction: number) {
    this.current.set(place, weight * Math.max(0, Math.min(1, fraction)));
    this.report(false);
  }

  finish(place: number, weight: number) {
    this.done += weight;
    this.current.delete(place);
    this.report(true);
  }

  private report(always: boolean) {
    const time = this.now();
    if (!always && time - this.sent < sendEvery) return;
    this.sent = time;
    const underway = [...this.current.values()].reduce((sum, part) => sum + part, 0);
    this.shown = Math.max(this.shown, Math.min(1, (this.done + underway) / this.total));
    const elapsed = time - this.started;
    if (elapsed >= knownAfter && this.shown >= 0.01) {
      const estimate = elapsed / 1000 * (1 - this.shown) / this.shown;
      const passed = (time - this.estimated) / 1000;
      const expected = Math.max(0, (this.secondsLeft ?? estimate) - passed);
      this.secondsLeft = this.secondsLeft === undefined ? estimate
        : expected + (estimate - expected) * (1 - Math.exp(-passed / settleSeconds));
      if (this.shown === 1) this.secondsLeft = 0;
    }
    this.estimated = time;
    this.send(this.shown, this.secondsLeft === undefined ? undefined : Math.round(this.secondsLeft));
  }
}
