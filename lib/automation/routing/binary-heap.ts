import "server-only";

/**
 * Generic binary min-heap keyed by a comparator function.
 *
 * Used as the priority queue for Dijkstra / A* in the unified route planner.
 * Replaces the previous `frontier.sort()` approach in `dijkstra.ts` — sorting
 * a large array on every pop is O(n log n) *per pop*, making pathfinding on
 * dense graphs (V ≈ 91 waypoints, potentially thousands of frontier entries)
 * measurably slow. A heap gives O(log n) push and pop, cutting a full
 * pathfind from many hundreds of milliseconds to single-digit milliseconds
 * on our system sizes.
 *
 * Design choices:
 *  - The comparator returns `<0` when `a` should pop before `b`; matching
 *    `Array.prototype.sort` conventions.
 *  - No `decreaseKey` operation. Dijkstra/A* handle this by pushing a fresh
 *    entry for the improved cost and skipping stale pops via a
 *    `bestCost.get(...) < popped.cost` check at pop time.
 *  - Backed by a plain array; no external deps.
 *
 * Not thread-safe. Not needed — the automation loop is single-threaded.
 */
export class MinHeap<T> {
  private data: T[] = [];

  constructor(private readonly compare: (a: T, b: T) => number) {}

  size(): number {
    return this.data.length;
  }

  peek(): T | undefined {
    return this.data.length === 0 ? undefined : this.data[0];
  }

  push(value: T): void {
    this.data.push(value);
    this.siftUp(this.data.length - 1);
  }

  pop(): T | undefined {
    if (this.data.length === 0) return undefined;
    const top = this.data[0];
    const last = this.data.pop() as T;
    // The `!== 0` guard covers the case where the popped element WAS the
    // last one — `pop()` above already removed it and there's nothing left
    // to sift down.
    if (this.data.length > 0) {
      this.data[0] = last;
      this.siftDown(0);
    }
    return top;
  }

  private siftUp(index: number): void {
    let i = index;
    const item = this.data[i];
    while (i > 0) {
      const parentIndex = (i - 1) >>> 1;
      const parent = this.data[parentIndex];
      if (this.compare(item, parent) >= 0) break;
      this.data[i] = parent;
      i = parentIndex;
    }
    this.data[i] = item;
  }

  private siftDown(index: number): void {
    const n = this.data.length;
    const item = this.data[index];
    let i = index;
    // Loop while at least a left child exists.
    while (true) {
      const left = 2 * i + 1;
      if (left >= n) break;
      const right = left + 1;
      let smallestChild = left;
      if (right < n && this.compare(this.data[right], this.data[left]) < 0) {
        smallestChild = right;
      }
      if (this.compare(this.data[smallestChild], item) >= 0) break;
      this.data[i] = this.data[smallestChild];
      i = smallestChild;
    }
    this.data[i] = item;
  }
}
