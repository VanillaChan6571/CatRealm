import { useEffect, useRef, useState, type ComponentType } from 'react';
import { createPortal } from 'react-dom';
import { Moon, PowerOff, Snowflake } from 'lucide-react';
import { RADIO_STATIONS, useRadioStore, type RadioScene } from '../../lib/catRealmRadio';

type WheelOption = {
  id: string;
  label: string;
  Icon: ComponentType<{ className?: string }>;
  fill: string;
  glow: string;
};

const SCENE_LOOK: Record<RadioScene, { Icon: WheelOption['Icon']; fill: string; glow: string }> = {
  night: { Icon: Moon, fill: '#2a2464', glow: '#7c6be0' },
  winter: { Icon: Snowflake, fill: '#173a5c', glow: '#7dd3fc' },
};
const OFF_ID = 'off';
const OUTER = 180;
const INNER = 76;
// Pointing within this distance of the hub doesn't pick a slice.
const DEAD_ZONE = 34;

function polar(angleDeg: number, radius: number) {
  const a = (angleDeg * Math.PI) / 180;
  return { x: Math.cos(a) * radius, y: Math.sin(a) * radius };
}

function slicePath(start: number, end: number) {
  const gap = 1.6;
  const [a0, a1] = [start + gap, end - gap];
  const large = a1 - a0 > 180 ? 1 : 0;
  const o0 = polar(a0, OUTER);
  const o1 = polar(a1, OUTER);
  const i1 = polar(a1, INNER);
  const i0 = polar(a0, INNER);
  return `M ${o0.x} ${o0.y} A ${OUTER} ${OUTER} 0 ${large} 1 ${o1.x} ${o1.y} L ${i1.x} ${i1.y} A ${INNER} ${INNER} 0 ${large} 0 ${i0.x} ${i0.y} Z`;
}

/**
 * GTA-style station picker: slices around a hub. Pointing toward a slice
 * highlights it (the hub names it), a click tunes in; arrows and Enter work
 * too, and Escape or a click outside closes it.
 */
export function RadioWheel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const status = useRadioStore((s) => s.status);
  const stationId = useRadioStore((s) => s.stationId);
  const play = useRadioStore((s) => s.play);
  const stop = useRadioStore((s) => s.stop);
  const onAir = status === 'playing' || status === 'loading';

  const options: WheelOption[] = [
    ...RADIO_STATIONS.map((station) => ({ id: station.id, label: station.title, ...SCENE_LOOK[station.scene] })),
    { id: OFF_ID, label: 'Radio off', Icon: PowerOff, fill: '#24262f', glow: '#9aa3c7' },
  ];
  const step = 360 / options.length;
  // Slice i is centred at -90 + i*step (the first sits at the top).
  const centre = (i: number) => -90 + i * step;
  const currentIndex = onAir ? Math.max(0, options.findIndex((o) => o.id === stationId)) : options.length - 1;

  const [highlight, setHighlight] = useState(currentIndex);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setHighlight(currentIndex);
  }
  const wheelRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const choose = (index: number) => {
    const option = options[index];
    if (option.id === OFF_ID) stop();
    else if (!(onAir && option.id === stationId)) play(option.id);
    onClose();
  };

  useEffect(() => {
    if (!open) return;
    buttonRefs.current[highlight]?.focus();
    // Focus follows the highlight; only re-run when it changes.
  }, [open, highlight]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') setHighlight((i) => (i + 1) % options.length);
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') setHighlight((i) => (i - 1 + options.length) % options.length);
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose, options.length]);

  if (!open) return null;

  const indexAt = (clientX: number, clientY: number): number | null => {
    const box = wheelRef.current?.getBoundingClientRect();
    if (!box) return null;
    const dx = clientX - (box.left + box.width / 2);
    const dy = clientY - (box.top + box.height / 2);
    if (Math.hypot(dx, dy) < DEAD_ZONE) return null;
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI; // -180..180, 0 = right
    return Math.round((((angle + 90) % 360) + 360) % 360 / step) % options.length;
  };

  const highlighted = options[highlight];
  const highlightedOnAir = highlighted.id === OFF_ID ? !onAir : onAir && highlighted.id === stationId;

  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/55 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="CatRealm Radio stations"
      onMouseMove={(event) => {
        const index = indexAt(event.clientX, event.clientY);
        if (index !== null && index !== highlight) setHighlight(index);
      }}
      onClick={(event) => {
        // Clicks on a slice's button are handled there; elsewhere inside the
        // ring picks what the pointer aims at, and outside it closes.
        const box = wheelRef.current?.getBoundingClientRect();
        if (!box) return onClose();
        const dx = event.clientX - (box.left + box.width / 2);
        const dy = event.clientY - (box.top + box.height / 2);
        if (Math.hypot(dx, dy) > OUTER + 24) onClose();
        else {
          const index = indexAt(event.clientX, event.clientY);
          if (index !== null) choose(index);
        }
      }}
    >
      <div ref={wheelRef} className="radio-wheel-in relative" style={{ width: OUTER * 2 + 40, height: OUTER * 2 + 40 }}>
        <svg viewBox={`${-OUTER - 20} ${-OUTER - 20} ${OUTER * 2 + 40} ${OUTER * 2 + 40}`} className="absolute inset-0 h-full w-full" aria-hidden="true">
          {options.map((option, i) => {
            const mid = centre(i);
            const lit = i === highlight;
            const nudge = lit ? polar(mid, 10) : { x: 0, y: 0 };
            return (
              <g key={option.id} transform={`translate(${nudge.x} ${nudge.y})`} style={{ transition: 'transform 140ms ease-out' }}>
                <path
                  d={slicePath(mid - step / 2, mid + step / 2)}
                  fill={option.fill}
                  fillOpacity={lit ? 1 : 0.82}
                  stroke={lit ? option.glow : 'rgba(255,255,255,0.12)'}
                  strokeWidth={lit ? 3 : 1.5}
                />
              </g>
            );
          })}
          <circle r={INNER - 8} fill="#0c0e1d" stroke="rgba(255,255,255,0.14)" strokeWidth="1.5" />
        </svg>

        {options.map((option, i) => {
          const point = polar(centre(i), (OUTER + INNER) / 2);
          const lit = i === highlight;
          const live = option.id === OFF_ID ? false : onAir && option.id === stationId;
          return (
            <button
              key={option.id}
              ref={(el) => { buttonRefs.current[i] = el; }}
              type="button"
              aria-pressed={option.id === OFF_ID ? !onAir : live}
              onClick={(event) => { event.stopPropagation(); choose(i); }}
              onFocus={() => setHighlight(i)}
              className="absolute flex h-24 w-28 -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center gap-1.5 rounded-2xl text-center outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              style={{ left: `calc(50% + ${point.x}px)`, top: `calc(50% + ${point.y}px)` }}
            >
              <option.Icon className={`h-7 w-7 transition-transform ${lit ? 'scale-110 text-white' : 'text-white/70'}`} />
              <span className={`text-xs font-semibold ${lit ? 'text-white' : 'text-white/70'}`}>{option.label}</span>
              {live && <span className="rounded-full bg-[#e9a6c6] px-1.5 text-[9px] font-bold uppercase tracking-wider text-[#3a1026]">On air</span>}
            </button>
          );
        })}

        <div className="pointer-events-none absolute left-1/2 top-1/2 flex w-32 -translate-x-1/2 -translate-y-1/2 flex-col items-center text-center" aria-live="polite">
          <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-white/55">CatRealm Radio</span>
          <span className="mt-1 text-sm font-bold leading-tight text-white">{highlighted.label}</span>
          <span className="mt-0.5 text-[11px] text-white/60">
            {highlighted.id === OFF_ID
              ? (onAir ? 'Turn the radio off' : 'Radio is off')
              : highlightedOnAir ? 'Playing now' : 'Click to tune in'}
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
