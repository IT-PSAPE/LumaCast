import type { ExportSink } from '../shared/desktop-api';
import { ExportSinkRegistry } from './export-sink';
import { PortableCopyJobRegistry } from './portable-project-copy';
import type { RetirableExportSinks } from './window-lifetime';

/** Window-scoped export and portable-copy work drains before close/reload. */
export class ChordWindowWork implements RetirableExportSinks {
  private retirement: Promise<void> | null = null;

  constructor(
    private readonly exports: ExportSinkRegistry,
    readonly portableCopies: PortableCopyJobRegistry,
  ) {}

  open(path: string): Promise<ExportSink> { return this.exports.open(path); }
  write(id: string, position: number, bytes: Uint8Array): Promise<void> { return this.exports.write(id, position, bytes); }
  close(id: string): Promise<void> { return this.exports.close(id); }
  abort(id: string): Promise<void> { return this.exports.abort(id); }

  retire(): Promise<void> {
    if (!this.retirement) {
      const retirement = Promise.all([this.exports.retire(), this.portableCopies.retire()]).then(() => {});
      this.retirement = retirement;
      void retirement.catch(() => { if (this.retirement === retirement) this.retirement = null; });
    }
    return this.retirement;
  }
}
