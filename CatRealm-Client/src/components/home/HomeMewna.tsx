import { useEffect, useState, type RefObject } from 'react';
import { useSettingsStore } from '../../stores/settingsStore';
import { MEWNA_POSE_CHANGE_MS, mewnaPose, mewnaPosesFor, mewnaSrc } from '../../lib/mewnaPoses';

// She only appears when the empty side column has at least this much room.
const MIN_SPACE = 220;
const MAX_WIDTH = 300;
const EDGE = 16;

/**
 * Mewna standing in the empty space beside a Home page's content (the Friends
 * List on wide windows, say). She never covers content: she's measured into
 * the free column to the right of `scrollRef`'s content and hides when it's
 * too narrow. Clicking her changes pose.
 */
export function HomeMewna({ scrollRef, layoutKey }: {
  scrollRef: RefObject<HTMLDivElement | null>;
  // Changes when the page inside the scroll area changes, to re-measure.
  layoutKey: string;
}) {
  const show = useSettingsStore((s) => s.showHomeMewna);
  const [space, setSpace] = useState(0);
  const [step, setStep] = useState(0);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!show || !scroller) return;
    const measure = () => {
      const content = scroller.firstElementChild as HTMLElement | null;
      if (!content) return setSpace(0);
      const free = scroller.getBoundingClientRect().right - content.getBoundingClientRect().right - EDGE * 2;
      setSpace(Math.max(0, Math.floor(free)));
    };
    const frame = requestAnimationFrame(measure);
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    if (scroller.firstElementChild) observer.observe(scroller.firstElementChild);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [show, scrollRef, layoutKey]);

  useEffect(() => {
    if (!show) return;
    const timer = window.setInterval(() => {
      setNow(new Date());
      setStep((value) => value + 1);
    }, MEWNA_POSE_CHANGE_MS);
    return () => window.clearInterval(timer);
  }, [show]);

  const winterKey = now.getMonth();
  useEffect(() => {
    if (!show) return;
    for (const pose of mewnaPosesFor(new Date())) {
      const img = new Image();
      img.src = mewnaSrc(pose);
    }
  }, [show, winterKey]);

  if (!show || space < MIN_SPACE) return null;
  const pose = mewnaPose(now, step);
  const width = Math.min(space, MAX_WIDTH);

  return (
    <div className="pointer-events-none absolute bottom-3 z-0" style={{ right: EDGE, width }}>
      <div className="profile-float">
        <button
          type="button"
          onClick={() => { setNow(new Date()); setStep((value) => value + 1); }}
          className="pointer-events-auto block w-full rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-accent"
          aria-label="Mewna, CatRealm's guide. Click to change her pose."
          title="Mewna"
        >
          <img
            key={pose}
            src={mewnaSrc(pose)}
            alt=""
            draggable={false}
            className="tour-guide-pop mx-auto max-h-[70vh] w-full select-none object-contain object-bottom drop-shadow-[0_14px_24px_rgba(0,0,0,0.45)]"
          />
        </button>
      </div>
    </div>
  );
}
