import { describe, expect, it } from "vitest";

import { MinHeap } from "@/lib/automation/routing/binary-heap";

describe("MinHeap", () => {
  it("returns undefined when popping empty", () => {
    const heap = new MinHeap<number>((a, b) => a - b);
    expect(heap.pop()).toBeUndefined();
    expect(heap.peek()).toBeUndefined();
    expect(heap.size()).toBe(0);
  });

  it("pops values in ascending order for a number heap", () => {
    const heap = new MinHeap<number>((a, b) => a - b);
    for (const n of [5, 3, 8, 1, 7, 4, 2, 6]) heap.push(n);
    const popped: number[] = [];
    while (heap.size() > 0) popped.push(heap.pop()!);
    expect(popped).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("handles duplicate values without loss", () => {
    const heap = new MinHeap<number>((a, b) => a - b);
    for (const n of [3, 1, 2, 1, 3, 2]) heap.push(n);
    const popped: number[] = [];
    while (heap.size() > 0) popped.push(heap.pop()!);
    expect(popped).toEqual([1, 1, 2, 2, 3, 3]);
  });

  it("peek returns the smallest value without removing it", () => {
    const heap = new MinHeap<number>((a, b) => a - b);
    for (const n of [5, 3, 8, 1]) heap.push(n);
    expect(heap.peek()).toBe(1);
    expect(heap.size()).toBe(4);
    expect(heap.pop()).toBe(1);
    expect(heap.peek()).toBe(3);
  });

  it("respects a custom comparator (max-heap via reversed compare)", () => {
    const heap = new MinHeap<number>((a, b) => b - a);
    for (const n of [5, 3, 8, 1, 7]) heap.push(n);
    const popped: number[] = [];
    while (heap.size() > 0) popped.push(heap.pop()!);
    expect(popped).toEqual([8, 7, 5, 3, 1]);
  });

  it("orders objects by comparator field", () => {
    interface Node {
      symbol: string;
      cost: number;
    }
    const heap = new MinHeap<Node>((a, b) => a.cost - b.cost);
    heap.push({ symbol: "A", cost: 10 });
    heap.push({ symbol: "B", cost: 3 });
    heap.push({ symbol: "C", cost: 7 });
    heap.push({ symbol: "D", cost: 1 });
    expect(heap.pop()?.symbol).toBe("D");
    expect(heap.pop()?.symbol).toBe("B");
    expect(heap.pop()?.symbol).toBe("C");
    expect(heap.pop()?.symbol).toBe("A");
  });

  it("size tracks push/pop correctly", () => {
    const heap = new MinHeap<number>((a, b) => a - b);
    expect(heap.size()).toBe(0);
    heap.push(1);
    heap.push(2);
    heap.push(3);
    expect(heap.size()).toBe(3);
    heap.pop();
    expect(heap.size()).toBe(2);
    heap.pop();
    heap.pop();
    heap.pop(); // extra pop on empty
    expect(heap.size()).toBe(0);
  });

  it("survives interleaved push/pop", () => {
    const heap = new MinHeap<number>((a, b) => a - b);
    heap.push(5);
    heap.push(3);
    expect(heap.pop()).toBe(3);
    heap.push(1);
    heap.push(4);
    expect(heap.pop()).toBe(1);
    heap.push(2);
    expect(heap.pop()).toBe(2);
    expect(heap.pop()).toBe(4);
    expect(heap.pop()).toBe(5);
    expect(heap.pop()).toBeUndefined();
  });

  it("matches sort-based ordering on random inputs (invariant fuzz)", () => {
    const rng = seededRng(0xC0FFEE);
    for (let trial = 0; trial < 20; trial++) {
      const N = 100;
      const values = Array.from({ length: N }, () =>
        Math.floor(rng() * 10_000)
      );
      const heap = new MinHeap<number>((a, b) => a - b);
      for (const v of values) heap.push(v);
      const heapOrder: number[] = [];
      while (heap.size() > 0) heapOrder.push(heap.pop()!);
      const sortOrder = [...values].sort((a, b) => a - b);
      expect(heapOrder).toEqual(sortOrder);
    }
  });
});

// Deterministic PRNG for the fuzz test — mulberry32.
function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
