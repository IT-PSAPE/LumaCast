/** Ids as assistants see them: the first part is enough to tell photos apart and saves a lot of text. */
const LENGTH = 8;

export class ShortIds {
  private readonly full = new Map<string, string>();
  private readonly shared = new Set<string>();
  constructor(ids: Iterable<string>, private readonly what: string) {
    for (const id of ids) {
      const short = id.slice(0, LENGTH);
      if (this.full.has(short)) this.shared.add(short);
      this.full.set(id, id);
      this.full.set(short, id);
    }
  }
  short(id: string): string {
    const short = id.slice(0, LENGTH);
    return this.shared.has(short) ? id : short;
  }
  find(id: string): string {
    const found = this.shared.has(id) ? undefined : this.full.get(id);
    if (!found) throw new Error(`NOT_FOUND: ${this.what} ${id}`);
    return found;
  }
}
