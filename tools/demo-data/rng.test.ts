import { describe, expect, it } from "vitest";
import { createRng, hashSeed } from "./rng.ts";

const draw = (seed: number, count = 20): number[] => {
  const rng = createRng(seed);
  return Array.from({ length: count }, () => rng.next());
};

describe("createRng", () => {
  it("gives the same sequence for the same seed", () => {
    expect(draw(42)).toEqual(draw(42));
  });

  it("gives different sequences for different seeds", () => {
    expect(draw(42)).not.toEqual(draw(43));
  });

  it("is mulberry32: pinned values, so a seed keeps meaning the same plan (0.62707394... is the published first value for seed 1)", () => {
    expect(draw(1, 3).map((n) => Math.floor(n * 1e6))).toEqual([627073, 2735, 527447]);
  });

  it("stays in [0, 1) and int() stays in its bounds, both ends reachable", () => {
    const rng = createRng(7);
    const seen = new Set<number>();
    for (let i = 0; i < 2000; i++) {
      const f = rng.next();
      expect(f).toBeGreaterThanOrEqual(0);
      expect(f).toBeLessThan(1);
      seen.add(rng.int(3, 6));
    }
    expect([...seen].sort()).toEqual([3, 4, 5, 6]);
  });

  it("shuffle keeps the items and does not touch its input", () => {
    const input = [1, 2, 3, 4, 5, 6, 7, 8];
    const out = createRng(5).shuffle(input);
    expect(input).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect([...out].sort()).toEqual(input);
    expect(createRng(5).shuffle(input)).toEqual(out);
  });

  it("sample returns distinct items, at most what exists", () => {
    const rng = createRng(9);
    const out = rng.sample(["a", "b", "c", "d"], 3);
    expect(new Set(out).size).toBe(3);
    expect(rng.sample(["a", "b"], 5)).toHaveLength(2);
    expect(rng.sample(["a", "b"], 0)).toEqual([]);
  });

  it("weighted follows the weights and never picks a zero weight", () => {
    const rng = createRng(11);
    const counts = { a: 0, b: 0, c: 0 };
    for (let i = 0; i < 3000; i++) counts[rng.weighted({ a: 3, b: 1, c: 0 })]++;
    expect(counts.c).toBe(0);
    expect(counts.a).toBeGreaterThan(counts.b * 2);
  });

  it("pick refuses an empty list", () => {
    expect(() => createRng(1).pick([])).toThrow();
  });
});

describe("hashSeed", () => {
  it("is stable and sensitive to every part", () => {
    expect(hashSeed(42, "venue", 1)).toBe(hashSeed(42, "venue", 1));
    expect(hashSeed(42, "venue", 1)).not.toBe(hashSeed(42, "venue", 2));
    expect(hashSeed(42, "venue", 1)).not.toBe(hashSeed(43, "venue", 1));
  });
});
