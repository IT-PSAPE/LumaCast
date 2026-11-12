/** Recent changes kept so a client can ask for "what changed since version N". */
const MAX_LOGGED_CHANGES = 500;
const MAX_LOGGED_IDS = 100_000;

type LoggedChange = {
  version: number;
  ids: string[];
  removed: string[];
  /** Photos were added, removed or moved, so the catalog order changed. */
  membership: boolean;
};

export type ChangesSince = {
  upserts: Set<string>;
  removed: Set<string>;
  membership: boolean;
};

/**
 * A bounded log of which photos changed at each catalog version. The version
 * starts at a random point so a client holding one from an earlier service
 * instance is never mistaken for current.
 */
export class ChangeLog {
  version = Math.floor(Math.random() * 1_000_000_000);
  private changes: LoggedChange[] = [];

  record(ids: string[], removed: string[], membership: boolean) {
    this.version += 1;
    this.changes.push({ version: this.version, ids, removed, membership });
    let total = this.changes.reduce((n, c) => n + c.ids.length + c.removed.length, 0);
    while (
      this.changes.length > 1 &&
      (this.changes.length > MAX_LOGGED_CHANGES || total > MAX_LOGGED_IDS)
    ) {
      const dropped = this.changes.shift()!;
      total -= dropped.ids.length + dropped.removed.length;
    }
  }

  /** Everything that changed after `since`, or null when the log no longer covers that version. */
  since(since: number | undefined): ChangesSince | null {
    if (since === undefined || since > this.version) return null;
    const first = this.changes[0];
    if (since < this.version && (!first || first.version > since + 1)) return null;
    const upserts = new Set<string>();
    const removed = new Set<string>();
    let membership = false;
    for (const change of this.changes) {
      if (change.version <= since) continue;
      for (const id of change.removed) {
        upserts.delete(id);
        removed.add(id);
      }
      for (const id of change.ids) {
        removed.delete(id);
        upserts.add(id);
      }
      membership ||= change.membership;
    }
    return { upserts, removed, membership };
  }
}
