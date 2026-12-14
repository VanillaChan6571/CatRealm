import { describe, expect, it } from 'vitest';
import { MAX_PILE, createSnow, flakeCountFor, pileHeightAt, resizeSnow, stepSnow, type SnowState } from '../snowfall';

// Deterministic stand-in for Math.random.
function seeded(seed = 1) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

const totalPile = (state: SnowState) => state.pile.reduce((sum, h) => sum + h, 0);

describe('snowfall', () => {
  it('lets flakes fall and pile up along the bottom', () => {
    const random = seeded();
    const snow = createSnow(400, 300, random);
    for (let i = 0; i < 1200; i++) stepSnow(snow, 1, null, random);
    expect(totalPile(snow)).toBeGreaterThan(0);
    expect(Math.max(...snow.pile)).toBeLessThanOrEqual(MAX_PILE);
    for (const flake of snow.flakes) expect(flake.y).toBeLessThanOrEqual(300);
  });

  it('pushes flakes away from a moving pointer', () => {
    const random = seeded(7);
    const snow = createSnow(400, 300, random);
    snow.flakes = [{ x: 210, y: 150, vx: 0, vy: 0, r: 2, phase: 0 }];
    stepSnow(snow, 1, { x: 200, y: 150, vx: 0, vy: 0 }, random);
    expect(snow.flakes[0].x).toBeGreaterThan(210);
  });

  it('digs into the pile under the pointer and throws snow back up', () => {
    const random = seeded(3);
    const snow = createSnow(400, 300, random);
    snow.flakes = snow.flakes.map((f) => ({ ...f, y: -200 })); // keep the air clear
    snow.pile.fill(20);
    const before = pileHeightAt(snow, 200);
    stepSnow(snow, 1, { x: 200, y: 285, vx: 6, vy: 0 }, random);
    expect(pileHeightAt(snow, 200)).toBeLessThan(before);
    expect(pileHeightAt(snow, 20)).toBeCloseTo(20, 1); // far away, untouched (bar melting)
    expect(snow.flakes.some((f) => f.vy < 0)).toBe(true);
  });

  it('melts slowly so the pile never fills the screen', () => {
    const random = seeded(5);
    const snow = createSnow(200, 200, random);
    snow.flakes = [];
    snow.pile.fill(5);
    for (let i = 0; i < 600; i++) stepSnow(snow, 1, null, random);
    expect(Math.max(...snow.pile)).toBeLessThan(5);
  });

  it('fills a window that grew right away, keeps the pile, and trims when it shrinks', () => {
    const random = seeded(11);
    const small = createSnow(800, 600, random);
    small.pile.fill(10);
    const big = resizeSnow(small, 2000, 1100, random);
    expect(big.flakes.length).toBe(flakeCountFor(2000, 1100));
    expect(big.flakes.length).toBeGreaterThan(small.flakes.length);
    // Snow reaches the newly opened right-hand side immediately.
    expect(big.flakes.filter((f) => f.x > 1200).length).toBeGreaterThan(big.flakes.length / 5);
    expect(pileHeightAt(big, 400)).toBe(10); // the old drift stays
    expect(pileHeightAt(big, 1800)).toBe(0); // new ground starts bare
    for (let i = 0; i < 60; i++) stepSnow(big, 1, null, random);
    expect(big.flakes.every((f) => f.x >= -10 && f.x <= 2010)).toBe(true);

    const shrunk = resizeSnow(big, 600, 400, random);
    expect(shrunk.flakes.length).toBe(flakeCountFor(600, 400));
    expect(shrunk.flakes.every((f) => f.x <= 610 && f.y <= 400)).toBe(true);
  });
});
