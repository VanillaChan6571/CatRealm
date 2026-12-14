// Client-wide snowfall for CatRealm Radio: flakes drift down, pile up along the
// bottom edge, and the mouse blows flakes away and digs into the pile. Pure
// simulation (no DOM) so it can be tested; SnowLayer draws it.

export type Flake = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  phase: number;
};

export type Pointer = { x: number; y: number; vx: number; vy: number } | null;

export type SnowState = {
  width: number;
  height: number;
  flakes: Flake[];
  // Pile height (px) per column of PILE_COLUMN px along the bottom.
  pile: Float32Array;
};

export const PILE_COLUMN = 4;
export const MAX_PILE = 34;
const FALL_SPEED = 0.55; // px per frame at 60 fps, before size scaling
const PUSH_RADIUS = 70;
const PUSH_STRENGTH = 0.9;
const DIG_RADIUS = 46;
// Slow enough that landing snow builds a drift within a minute or two.
const MELT_PER_FRAME = 0.0003;
// How much one landed flake adds, spread over its column and neighbours.
const LAND_AMOUNT = 6;

function rand(min: number, max: number, random: () => number) {
  return min + random() * (max - min);
}

function newFlake(width: number, random: () => number, y = -4): Flake {
  return {
    x: rand(0, width, random),
    y,
    vx: 0,
    vy: rand(0.6, 1.2, random) * FALL_SPEED,
    r: rand(1, 2.8, random),
    phase: rand(0, Math.PI * 2, random),
  };
}

/** Roughly one flake per 9,000 px² of screen, capped so big screens stay cheap. */
export function flakeCountFor(width: number, height: number): number {
  return Math.max(40, Math.min(220, Math.round((width * height) / 9000)));
}

export function createSnow(width: number, height: number, random: () => number = Math.random): SnowState {
  const flakes = Array.from({ length: flakeCountFor(width, height) }, () => newFlake(width, random, rand(-height, height, random)));
  return { width, height, flakes, pile: new Float32Array(Math.ceil(width / PILE_COLUMN) + 1) };
}

/**
 * Keep the pile and flakes when the window resizes, but match the flake count
 * to the new area: new flakes are scattered over the whole window (so a
 * window that just grew snows everywhere at once) and extras are dropped.
 */
export function resizeSnow(state: SnowState, width: number, height: number, random: () => number = Math.random): SnowState {
  const pile = new Float32Array(Math.ceil(width / PILE_COLUMN) + 1);
  pile.set(state.pile.subarray(0, Math.min(pile.length, state.pile.length)));
  const target = flakeCountFor(width, height);
  const flakes = state.flakes.slice(0, target).map((f) => (f.x > width + 10 ? { ...f, x: random() * width } : f));
  while (flakes.length < target) flakes.push(newFlake(width, random, rand(-height, height, random)));
  // Flakes the old, larger window had placed off-screen fall back into view.
  for (const f of flakes) if (f.y > height) f.y = rand(-height, 0, random);
  return { width, height, flakes, pile };
}

export function pileHeightAt(state: SnowState, x: number): number {
  const i = Math.max(0, Math.min(state.pile.length - 1, Math.floor(x / PILE_COLUMN)));
  return state.pile[i];
}

/**
 * Advances the snow by `frames` (1 = one 60 fps frame). Flakes that touch the
 * pile join it; the pointer pushes nearby flakes and scoops snow off the pile,
 * throwing it back into the air.
 */
export function stepSnow(state: SnowState, frames: number, pointer: Pointer, random: () => number = Math.random): void {
  const { width, height, flakes, pile } = state;
  const t = Math.min(frames, 3); // don't teleport after a long pause

  for (let i = 0; i < flakes.length; i++) {
    const f = flakes[i];
    f.phase += 0.02 * t;
    if (pointer) {
      const dx = f.x - pointer.x;
      const dy = f.y - pointer.y;
      const dist = Math.hypot(dx, dy);
      if (dist < PUSH_RADIUS && dist > 0.001) {
        const force = (1 - dist / PUSH_RADIUS) * PUSH_STRENGTH;
        f.vx += (dx / dist) * force + pointer.vx * 0.04 * force;
        f.vy += (dy / dist) * force + pointer.vy * 0.04 * force;
      }
    }
    // Drag back toward a gentle fall with a little sway.
    f.vx *= 0.94;
    f.vy = f.vy * 0.94 + (FALL_SPEED * (0.6 + f.r / 3)) * 0.06;
    f.x += (f.vx + Math.sin(f.phase) * 0.25) * t;
    f.y += f.vy * t;

    if (f.x < -10) f.x = width + 10;
    else if (f.x > width + 10) f.x = -10;

    const ground = height - pileHeightAt(state, f.x);
    if (f.y >= ground) {
      const col = Math.max(0, Math.min(pile.length - 1, Math.floor(f.x / PILE_COLUMN)));
      const amount = (f.r / 2) * LAND_AMOUNT;
      for (let d = -2; d <= 2; d++) {
        const c = col + d;
        if (c < 0 || c >= pile.length) continue;
        pile[c] = Math.min(MAX_PILE, pile[c] + amount * (d === 0 ? 0.4 : Math.abs(d) === 1 ? 0.2 : 0.1));
      }
      flakes[i] = newFlake(width, random);
    } else if (f.y < -height) {
      flakes[i] = newFlake(width, random);
    }
  }

  // The pointer digs into the pile and flings that snow back up.
  if (pointer && pointer.y > height - MAX_PILE - DIG_RADIUS) {
    const from = Math.max(0, Math.floor((pointer.x - DIG_RADIUS) / PILE_COLUMN));
    const to = Math.min(pile.length - 1, Math.ceil((pointer.x + DIG_RADIUS) / PILE_COLUMN));
    for (let c = from; c <= to; c++) {
      const top = height - pile[c];
      const dx = c * PILE_COLUMN - pointer.x;
      const dist = Math.hypot(dx, top - pointer.y);
      if (dist > DIG_RADIUS || pile[c] <= 0) continue;
      const scoop = Math.min(pile[c], (1 - dist / DIG_RADIUS) * 2.2 * t);
      pile[c] -= scoop;
      if (scoop > 0.6 && random() < 0.5) {
        const flake = newFlake(width, random, top - 2);
        flake.x = c * PILE_COLUMN;
        flake.vx = Math.sign(dx || 1) * rand(1.5, 4, random) + pointer.vx * 0.15;
        flake.vy = -rand(1.5, 4, random);
        flakes[Math.floor(random() * flakes.length)] = flake;
      }
    }
  }

  // Settle: snow slides off steep steps, and slowly melts so it never fills up.
  for (let c = 1; c < pile.length; c++) {
    const diff = pile[c] - pile[c - 1];
    if (Math.abs(diff) > 2) {
      const move = diff * 0.25;
      pile[c] -= move;
      pile[c - 1] += move;
    }
  }
  for (let c = 0; c < pile.length; c++) pile[c] = Math.max(0, pile[c] - MELT_PER_FRAME * t);
}
