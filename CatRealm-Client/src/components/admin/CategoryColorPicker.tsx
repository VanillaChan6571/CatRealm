import { useId } from 'react';
import { Check, Palette, Wand2 } from 'lucide-react';
import { CATEGORY_COLOR_SLOTS, categoryHeaderColor, colorOverrideCss } from '../../lib/categoryColors';

const SLOT_NAMES = ['Blue', 'Pink', 'Green', 'Amber', 'Violet', 'Cyan'];

/**
 * Name colour for staff: the unset option (a category's automatic theme
 * colour, or a channel's normal colour), one of the six theme colours (which
 * still adapt to each member's theme), or a fixed custom colour.
 */
export function CategoryColorPicker({
  value, onChange, autoIndex = 0, previewName, label = 'Header color', unsetLabel = 'Automatic', unsetColor, previewClassName = 'text-xs font-semibold uppercase',
}: {
  value: string | null;
  onChange: (next: string | null) => void;
  // A category's position, which picks its automatic colour.
  autoIndex?: number;
  previewName: string;
  label?: string;
  unsetLabel?: string;
  // The colour when unset; defaults to the category's automatic theme colour.
  unsetColor?: string;
  previewClassName?: string;
}) {
  const unset = unsetColor ?? categoryHeaderColor(null, autoIndex);
  const current = colorOverrideCss(value) ?? unset;
  const customId = useId();
  const isCustom = !!value && value.startsWith('#');
  const swatch = 'relative flex h-9 w-9 items-center justify-center rounded-full border-2 transition-transform hover:scale-105';

  return (
    <div className="space-y-3">
      <div>
        <p className="text-xs font-semibold uppercase text-text-secondary">{label}</p>
        <p className="mt-0.5 text-xs text-text-muted">
          Theme colors suit every member's theme. A custom color looks the same for everyone.
        </p>
      </div>

      <div className="rounded-lg bg-bg-sidebar px-3 py-2.5">
        <p className={previewClassName} style={{ color: current }}>
          {previewName}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label={label}>
        <button
          type="button"
          role="radio"
          aria-checked={value === null}
          onClick={() => onChange(null)}
          className={`flex h-9 items-center gap-1.5 rounded-full border-2 px-3 text-xs font-semibold text-text-primary ${
            value === null ? 'border-text-primary' : 'border-border'
          }`}
          title={unsetLabel === 'Automatic' ? "Use the theme's color for this position" : 'Use the normal color'}
        >
          <Wand2 className="h-3.5 w-3.5" style={{ color: unset }} aria-hidden="true" />
          {unsetLabel}
        </button>
        {Array.from({ length: CATEGORY_COLOR_SLOTS }, (_, i) => {
          const slot = `theme-${i + 1}`;
          return (
            <button
              key={slot}
              type="button"
              role="radio"
              aria-checked={value === slot}
              aria-label={`Theme ${SLOT_NAMES[i].toLowerCase()}`}
              title={`Theme ${SLOT_NAMES[i].toLowerCase()}`}
              onClick={() => onChange(slot)}
              className={`${swatch} ${value === slot ? 'border-text-primary' : 'border-transparent'}`}
              style={{ backgroundColor: `var(--color-category-${i + 1})` }}
            >
              {value === slot && <Check className="h-4 w-4 text-bg-deepest" aria-hidden="true" />}
            </button>
          );
        })}
        <label
          htmlFor={customId}
          className={`${swatch} cursor-pointer overflow-hidden ${isCustom ? 'border-text-primary' : 'border-border'}`}
          style={isCustom ? { backgroundColor: value ?? undefined } : undefined}
          title="Custom color"
        >
          {!isCustom && <Palette className="h-4 w-4 text-text-muted" aria-hidden="true" />}
          <input
            id={customId}
            type="color"
            value={isCustom ? value ?? '#7c5cff' : '#7c5cff'}
            onChange={(event) => onChange(event.target.value.toLowerCase())}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            aria-label={`Custom ${label.toLowerCase()}`}
          />
        </label>
      </div>
    </div>
  );
}
