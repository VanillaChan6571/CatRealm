import { useState, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';

export function SectionLabel({ children }: { children: ReactNode }) {
  return <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#9aa3c7]">{children}</p>;
}

/** A card with an optional back face; flipping is a real 3D turn. */
export function FlipCard({ title, backTitle, front, back, onFlip, flipped: controlledFlipped, flipLabel }: {
  title: ReactNode;
  backTitle?: ReactNode;
  front: ReactNode;
  back?: ReactNode;
  /** When given, the flip button calls this instead of flipping locally. */
  onFlip?: () => void;
  flipped?: boolean;
  flipLabel?: string;
}) {
  const [localFlipped, setLocalFlipped] = useState(false);
  const hasBack = back !== undefined && back !== null;
  // Without a back face, never rest rotated (the front would be hidden).
  const flipped = hasBack ? (controlledFlipped ?? localFlipped) : false;
  const canFlip = hasBack || !!onFlip;
  const face = 'col-start-1 row-start-1 flex flex-col gap-2.5 rounded-xl border border-[#2b3160] bg-[#161a33] p-3.5 [backface-visibility:hidden]';

  return (
    <div className="relative [perspective:1200px]">
      <div
        className="grid transition-transform duration-500 [transform-style:preserve-3d] motion-reduce:transition-none"
        style={{ transform: flipped ? 'rotateY(180deg)' : 'rotateY(0deg)' }}
      >
        <div className={face} aria-hidden={flipped}>
          <div className="pr-9"><SectionLabel>{title}</SectionLabel></div>
          {front}
        </div>
        {hasBack && (
          <div className={`${face} [transform:rotateY(180deg)]`} aria-hidden={!flipped}>
            <div className="pr-9"><SectionLabel>{backTitle ?? title}</SectionLabel></div>
            {back}
          </div>
        )}
      </div>
      {canFlip && (
        <button
          type="button"
          onClick={() => (onFlip ? onFlip() : setLocalFlipped((value) => !value))}
          aria-label={flipLabel ?? 'Flip card'}
          className="absolute right-2 top-2 z-10 flex h-8 w-8 items-center justify-center rounded-lg border border-[#2b3160] bg-[#0f1226] text-[#b9c4ff] hover:text-white"
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
