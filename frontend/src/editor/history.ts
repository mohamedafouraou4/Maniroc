/** Undo/redo of whole-document snapshots. Edits with the same key within a
 *  second (typing, dragging) merge into one undo step. */
export class History<T> {
  private past: T[] = [];
  private future: T[] = [];
  private lastKey = '';
  private lastTime = 0;

  constructor(private limit = 100) {}

  record(previous: T, key = ''): void {
    const now = Date.now();
    if (key && key === this.lastKey && now - this.lastTime < 1000) {
      this.lastTime = now;
      return;
    }
    this.past.push(previous);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
    this.lastKey = key;
    this.lastTime = now;
  }

  undo(current: T): T | undefined {
    const prev = this.past.pop();
    if (prev === undefined) return undefined;
    this.future.push(current);
    this.lastKey = '';
    return prev;
  }

  redo(current: T): T | undefined {
    const next = this.future.pop();
    if (next === undefined) return undefined;
    this.past.push(current);
    this.lastKey = '';
    return next;
  }

  clear(): void {
    this.past = [];
    this.future = [];
    this.lastKey = '';
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }
}
