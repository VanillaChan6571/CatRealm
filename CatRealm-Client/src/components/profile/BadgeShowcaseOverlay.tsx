import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { ProfileBadgeShowcase } from './ProfileBadges';

const CLOSE_MS = 220;

/**
 * Full-screen badge preview: the badge art blooms in behind, the badge pops,
 * then its name and description rise in; closing plays it in reverse.
 * Rendered in a portal so tilted or transformed parents can't distort it.
 */
export function BadgeShowcaseOverlay({ showcase, onClosed }: {
  showcase: ProfileBadgeShowcase;
  /** Called once the close animation has finished. */
  onClosed: () => void;
}) {
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const onClosedRef = useRef(onClosed);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    onClosedRef.current = onClosed;
  }, [onClosed]);

  const close = () => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    timer.current = window.setTimeout(() => onClosedRef.current(), CLOSE_MS);
  };

  useEffect(() => {
    // Capture phase, so Escape closes only the preview and not a profile view
    // listening on window underneath it.
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopImmediatePropagation();
      if (closingRef.current) return;
      closingRef.current = true;
      setClosing(true);
      timer.current = window.setTimeout(() => onClosedRef.current(), CLOSE_MS);
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, []);

  const backdropSrc = showcase.backgroundSrc ?? showcase.imageSrc;

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center overflow-hidden bg-black/80 p-6"
      role="dialog"
      aria-modal="true"
      aria-label={`${showcase.label} badge preview`}
      onClick={close}
    >
      {backdropSrc && (
        <div
          className={`absolute inset-0 bg-cover bg-center opacity-0 will-change-transform ${
            closing
              ? 'animate-[badge-backdrop-fade_180ms_ease-in_forwards]'
              : 'animate-[badge-backdrop-bloom_360ms_ease-out_160ms_forwards]'
          }`}
          style={{ backgroundImage: `url("${backdropSrc}")` }}
        />
      )}
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,rgba(255,255,255,0.12),transparent_34%),linear-gradient(135deg,rgba(5,8,18,0.70),rgba(41,7,42,0.82))]" />
      <button
        type="button"
        onClick={close}
        className="absolute right-5 top-5 z-10 rounded-full border border-white/15 bg-black/45 p-2 text-white/80 transition-colors hover:bg-white/10 hover:text-white"
        aria-label="Close badge preview"
      >
        <X className="h-5 w-5" />
      </button>
      <div
        className="relative z-10 flex max-w-[min(88vw,640px)] flex-col items-center p-6 text-center"
        onClick={(event) => event.stopPropagation()}
      >
        <img
          src={showcase.imageSrc}
          alt=""
          className={`max-h-[62vh] w-auto max-w-full object-contain drop-shadow-[0_18px_28px_rgba(0,0,0,0.60)] will-change-transform ${
            closing
              ? 'animate-[badge-showcase-close_180ms_ease-in_forwards]'
              : 'animate-[badge-image-pop_260ms_ease-out_both]'
          }`}
        />
        <div
          className={closing
            ? 'animate-[badge-info-close_150ms_ease-in_forwards]'
            : 'animate-[badge-info-in_240ms_ease-out_430ms_both]'}
        >
          <h2 className="mt-5 text-2xl font-semibold text-white">{showcase.label}</h2>
          {showcase.description && (
            <p className="mt-2 max-w-md text-sm text-[#d8d0df]">{showcase.description}</p>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
