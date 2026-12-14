import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { createSnow, resizeSnow, stepSnow, PILE_COLUMN, type Pointer, type SnowState } from '../../lib/snowfall';

// The pointer only pushes snow while it's moving.
const POINTER_IDLE_MS = 120;

function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function draw(ctx: CanvasRenderingContext2D, state: SnowState) {
  const { width, height, flakes, pile } = state;
  ctx.clearRect(0, 0, width, height);

  ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
  for (const f of flakes) {
    ctx.beginPath();
    ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
    ctx.fill();
  }

  // The pile: a soft white drift along the bottom edge.
  ctx.beginPath();
  ctx.moveTo(0, height);
  for (let c = 0; c < pile.length; c++) ctx.lineTo(c * PILE_COLUMN, height - pile[c]);
  ctx.lineTo(width, height);
  ctx.closePath();
  const gradient = ctx.createLinearGradient(0, height - 34, 0, height);
  gradient.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
  gradient.addColorStop(1, 'rgba(214, 228, 255, 0.9)');
  ctx.fillStyle = gradient;
  ctx.fill();
}

/**
 * Snow over the whole client. It ignores clicks, so the app stays usable
 * underneath; the mouse still blows flakes away and digs into the pile.
 */
export function SnowLayer({ active }: { active: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const enabled = active && !prefersReducedMotion();

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!enabled || !canvas || !ctx) return;

    let state = createSnow(window.innerWidth, window.innerHeight);
    let pointer: Pointer = null;
    let pointerAt = 0;
    let frame = 0;
    let last = performance.now();

    let fitted = { width: 0, height: 0, dpr: 0 };
    // Match the canvas and the simulation to the window. Called every frame:
    // maximizing or moving between monitors in the desktop app doesn't
    // reliably fire `resize`, so the size is checked directly.
    const fit = () => {
      const width = window.innerWidth;
      const height = window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (width === fitted.width && height === fitted.height && dpr === fitted.dpr) return;
      fitted = { width, height, dpr };
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      state = resizeSnow(state, width, height);
    };
    fit();

    const onMove = (event: PointerEvent) => {
      const now = performance.now();
      const dt = Math.max(1, now - pointerAt);
      pointer = pointer
        ? { x: event.clientX, y: event.clientY, vx: ((event.clientX - pointer.x) / dt) * 16, vy: ((event.clientY - pointer.y) / dt) * 16 }
        : { x: event.clientX, y: event.clientY, vx: 0, vy: 0 };
      pointerAt = now;
    };
    const onLeave = () => { pointer = null; };

    const tick = (now: number) => {
      const frames = (now - last) / (1000 / 60);
      last = now;
      fit();
      const moving = pointer && now - pointerAt < POINTER_IDLE_MS ? pointer : null;
      stepSnow(state, frames, moving);
      draw(ctx, state);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);

    window.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('pointerleave', onLeave);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerleave', onLeave);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [enabled]);

  if (!enabled) return null;
  return createPortal(
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-snow-layer=""
      className="pointer-events-none fixed inset-0 z-[45] h-full w-full"
    />,
    document.body,
  );
}
