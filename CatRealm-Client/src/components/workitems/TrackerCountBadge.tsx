// A regular flat-topped hexagon is 2/√3 as wide as it is tall, and each angled
// end takes a quarter of its width: 18px tall -> 21px wide, 5.25px ends.
const HEIGHT = 18;
const WIDTH = Math.round((HEIGHT * 2) / Math.sqrt(3));
const POINT = WIDTH / 4;

/**
 * Mint-green hexagon with a tracker's issue count, shown beside the channel in
 * the sidebar. It keeps a true hexagon shape up to three digits; only "999+"
 * widens it, with the same angled ends.
 */
export function TrackerCountBadge({ count, className = '' }: { count: number; className?: string }) {
  if (count <= 0) return null;
  const label = count > 999 ? '999+' : String(count);
  const wide = label.length > 3;
  const description = `${count} ${count === 1 ? 'issue' : 'issues'}`;
  return (
    <span
      title={description}
      aria-label={description}
      className={`inline-flex shrink-0 items-center justify-center font-bold leading-none tabular-nums text-[#0b3b2c] ${label.length >= 3 ? 'text-[8.5px]' : 'text-[10px]'} ${className}`}
      style={{
        height: HEIGHT,
        width: wide ? undefined : WIDTH,
        padding: wide ? `0 ${POINT + 1}px` : undefined,
        backgroundColor: '#86efc6',
        clipPath: `polygon(${POINT}px 0, calc(100% - ${POINT}px) 0, 100% 50%, calc(100% - ${POINT}px) 100%, ${POINT}px 100%, 0 50%)`,
      }}
    >
      {label}
    </span>
  );
}
