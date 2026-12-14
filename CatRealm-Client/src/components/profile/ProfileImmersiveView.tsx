import { useEffect, useRef, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowLeft } from 'lucide-react';
import { useMotionProfile } from '../../lib/motion';

/**
 * Full-viewport stage for the Cat Lab triptych profile. Replaces the modal
 * frame so the profile's own background fills the screen.
 */
export function ProfileImmersiveView({ open, onClose, title, children }: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  const motionProfile = useMotionProfile();
  const backRef = useRef<HTMLButtonElement>(null);
  // A full-screen layer must stop taking clicks as soon as it starts closing,
  // even if the fade-out is paused (e.g. a backgrounded window).
  const variants = {
    ...motionProfile.backdropVariants,
    exit: { ...(motionProfile.backdropVariants.exit as object), pointerEvents: 'none' as const },
  };

  useEffect(() => {
    if (!open) return;
    backRef.current?.focus();
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label={title}
          className="fixed inset-0 z-50 overflow-y-auto bg-transparent"
          variants={variants}
          initial="initial"
          animate="animate"
          exit="exit"
        >
          {/* The scene's backdrop lives here, not in the loaded profile, so it is
              there from the first frame instead of popping in after the fetch. */}
          <div className="invite-backdrop pointer-events-none fixed inset-0" aria-hidden="true">
            <div className="profile-stars" />
            <div className="invite-orb-a fixed left-[-160px] bottom-[-190px] h-[460px] w-[460px] rounded-full opacity-80 blur-[8px]" />
            <div className="invite-orb-b fixed right-[-130px] top-[88px] h-[390px] w-[390px] rounded-full opacity-70 blur-[7px]" />
          </div>
          <div className="pointer-events-none sticky top-0 z-30 flex items-center gap-3 px-5 py-4">
            <button
              ref={backRef}
              type="button"
              onClick={onClose}
              className="pointer-events-auto flex h-11 items-center gap-2 rounded-full border border-[#2b3160] bg-[#11142a]/90 px-4 text-sm font-semibold text-[#e8ebff] backdrop-blur hover:bg-[#1a1f40]"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              Back
            </button>
            <span className="rounded-full bg-[#11142a]/80 px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.1em] text-[#9aa3c7] backdrop-blur">
              {title}
            </span>
          </div>
          <div className="relative -mt-[76px] min-h-full">{children}</div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
