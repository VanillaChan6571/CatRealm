import { chibiSrc, useTypewriter, type ChibiPose } from './guideAssets';

/** Mewna with a speech bubble whose line types out (click it to finish); screen readers get the whole line. */
export function MewnaSays({ pose, line, lineKey }: { pose: ChibiPose; line: string; lineKey: string }) {
  const speech = useTypewriter(line, lineKey);
  return (
    <div className="flex items-end gap-3">
      <img
        key={pose}
        src={chibiSrc(pose)}
        alt=""
        aria-hidden="true"
        draggable={false}
        className="tour-guide-pop h-24 w-24 shrink-0 select-none object-contain drop-shadow-[0_8px_14px_rgba(0,0,0,0.35)]"
      />
      <div className="relative mb-2 min-w-0 flex-1 rounded-xl border border-accent/40 bg-bg-input px-3.5 py-2.5" onClick={speech.finish}>
        <span aria-hidden="true" className="absolute -left-[7px] bottom-4 h-3 w-3 rotate-45 border-b border-l border-accent/40 bg-bg-input" />
        <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-accent">Mewna</p>
        <p className="mt-0.5 text-sm leading-relaxed text-text-primary">
          <span aria-hidden="true">
            {speech.visible}
            <span className="invisible">{line.slice(speech.visible.length)}</span>
          </span>
          <span className="sr-only" aria-live="polite">{line}</span>
        </p>
      </div>
    </div>
  );
}
