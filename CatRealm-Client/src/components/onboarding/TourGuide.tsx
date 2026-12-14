import { chibiSrc, type ChibiPose } from './guideAssets';

/**
 * The CatRealm chibi beside the tour card. She faces right in the art, so on
 * the card's right-hand side she is mirrored to face (and point at) the card.
 */
export function TourGuide({ pose, side, talking }: { pose: ChibiPose; side: 'left' | 'right'; talking: boolean }) {
  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute bottom-0 w-[120px] ${side === 'left' ? '-left-[128px]' : '-right-[128px]'}`}
    >
      <div className={talking ? 'tour-guide-talk' : 'profile-float'}>
        {/* Mirror on a wrapper: the pop-in animation owns the image's transform. */}
        <div style={side === 'right' ? { transform: 'scaleX(-1)' } : undefined}>
          <img
            key={pose}
            src={chibiSrc(pose)}
            alt=""
            draggable={false}
            className="tour-guide-pop w-full select-none drop-shadow-[0_10px_18px_rgba(0,0,0,0.45)]"
          />
        </div>
      </div>
    </div>
  );
}
