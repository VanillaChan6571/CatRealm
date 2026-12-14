import { useId, useRef, useState } from 'react';
import { ImagePlus, RotateCcw, Trash2, X } from 'lucide-react';
import {
  DEFAULT_PROFILE_SCREEN_COLORS,
  DEFAULT_PROFILE_SCREEN_DIM,
  MAX_PROFILE_SCREEN_DIM,
  PROFILE_SCREEN_SLOTS,
  PROFILE_SCREEN_TEXT,
  contrastRatio,
  type ProfileScreenSlot,
  type ProfileScreenStyle,
  type ProfileScreensConfig,
} from '../../lib/profileScreens';

const SLOT_LABELS: Record<ProfileScreenSlot, string> = { left: 'Left', center: 'Center', right: 'Right' };
const ACCENT_SWATCHES = ['#6c63ff', '#e0679a', '#2fa37a', '#d98a1c', '#3b82f6', '#ef4444'];
const SURFACE_SWATCHES = ['#0d0f1e', '#111827', '#1a1033', '#0f2027', '#1f1410', '#0b1a12', '#1c1917', '#000000'];
const FRAME_SWATCHES = ['#05060b', '#1f2937', '#3b2c86', '#7c5cff', '#b45309', '#0e7490', '#be185d', '#e5e7eb'];
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

function ColorRow({ label, value, swatches, onChange }: {
  label: string;
  value: string;
  swatches: string[];
  onChange: (color: string) => void;
}) {
  const inputId = useId();
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={inputId} className="text-xs font-semibold text-[#b9c4ff]">{label}</label>
      <div className="flex flex-wrap items-center gap-1.5">
        {swatches.map((swatch) => (
          <button
            key={swatch}
            type="button"
            onClick={() => onChange(swatch)}
            aria-label={`${label} ${swatch}`}
            aria-pressed={value === swatch}
            className={`h-7 w-7 rounded-full border-2 ${value === swatch ? 'border-white' : 'border-white/15'}`}
            style={{ backgroundColor: swatch }}
          />
        ))}
        <input
          id={inputId}
          type="color"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="h-7 w-10 cursor-pointer rounded border border-[#2b3160] bg-transparent"
          title={`Custom ${label.toLowerCase()}`}
        />
      </div>
    </div>
  );
}

/**
 * Side panel for styling the three screens. Edits a draft the triptych shows
 * live; nothing is stored until Save.
 */
export function ProfileScreenStyler({ draft, onChange, resolveImage, onUploadImage, saveBlockedReason, onSave, onCancel }: {
  draft: ProfileScreensConfig;
  onChange: (next: ProfileScreensConfig) => void;
  resolveImage: (path: string) => string | null;
  onUploadImage: (file: File) => Promise<string>;
  saveBlockedReason: string | null;
  onSave: () => Promise<void>;
  onCancel: () => void;
}) {
  const [slot, setSlot] = useState<ProfileScreenSlot>('left');
  const [busy, setBusy] = useState<'upload' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const dimId = useId();

  const screen: ProfileScreenStyle = draft[slot] ?? {};
  const surface = screen.surface ?? DEFAULT_PROFILE_SCREEN_COLORS.surface;
  const frame = screen.frame ?? DEFAULT_PROFILE_SCREEN_COLORS.frame;
  const accent = draft.accent ?? DEFAULT_PROFILE_SCREEN_COLORS.accent;
  const lowContrast = contrastRatio(surface, PROFILE_SCREEN_TEXT) < 4.5;
  const imageUrl = screen.image ? resolveImage(screen.image) : null;

  const patchScreen = (patch: Partial<ProfileScreenStyle>) => {
    const next = { ...screen, ...patch };
    for (const key of Object.keys(next) as (keyof ProfileScreenStyle)[]) {
      if (next[key] === undefined) delete next[key];
    }
    onChange({ ...draft, [slot]: Object.keys(next).length > 0 ? next : undefined });
  };

  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      setError('Images can be up to 10 MB.');
      return;
    }
    setBusy('upload');
    setError(null);
    try {
      const path = await onUploadImage(file);
      patchScreen({ image: path, dim: screen.dim ?? DEFAULT_PROFILE_SCREEN_DIM });
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Upload failed.');
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const save = async () => {
    setBusy('save');
    setError(null);
    try {
      await onSave();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Could not save your style.');
      setBusy(null);
    }
  };

  return (
    <aside
      aria-label="Screen style"
      className="fixed inset-y-0 right-0 z-40 flex w-full max-w-[360px] flex-col border-l border-[#2b3160] bg-[#0b0d1c]/95 text-[#e8ebff] shadow-2xl backdrop-blur"
    >
      <div className="flex items-center justify-between border-b border-[#20264d] px-5 py-4">
        <h2 className="text-base font-semibold">Screen style</h2>
        <button type="button" onClick={onCancel} aria-label="Close screen style" className="rounded-lg p-1.5 text-[#9aa3c7] hover:bg-[#161a33] hover:text-white">
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-4">
        <ColorRow label="Accent" value={accent} swatches={ACCENT_SWATCHES} onChange={(color) => onChange({ ...draft, accent: color })} />

        <div className="flex gap-1 rounded-xl bg-[#161a33] p-1" role="tablist" aria-label="Screen">
          {PROFILE_SCREEN_SLOTS.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={slot === id}
              onClick={() => setSlot(id)}
              className={`h-9 flex-1 rounded-lg text-sm font-semibold ${slot === id ? 'bg-[#2b3160] text-white' : 'text-[#9aa3c7] hover:text-white'}`}
            >
              {SLOT_LABELS[id]}
            </button>
          ))}
        </div>

        <div className="flex flex-col gap-5" role="tabpanel" aria-label={`${SLOT_LABELS[slot]} screen`}>
          <ColorRow label="Screen color" value={surface} swatches={SURFACE_SWATCHES} onChange={(color) => patchScreen({ surface: color })} />
          {lowContrast && (
            <p className="-mt-3 text-xs text-[#ffc58a]">Text is hard to read on light screen colors. A darker color, or a background image, works better.</p>
          )}
          <ColorRow label="Frame color" value={frame} swatches={FRAME_SWATCHES} onChange={(color) => patchScreen({ frame: color })} />

          <div className="flex flex-col gap-2">
            <p className="text-xs font-semibold text-[#b9c4ff]">Background image</p>
            {imageUrl ? (
              <img src={imageUrl} alt="" className="h-28 w-full rounded-lg border border-[#2b3160] object-cover" />
            ) : (
              <p className="text-xs text-[#9aa3c7]">PNG, JPG, WebP or GIF, up to 10 MB.</p>
            )}
            <div className="flex gap-2">
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                className="sr-only"
                onChange={(event) => { void upload(event.target.files?.[0]); }}
              />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                disabled={busy !== null || !!saveBlockedReason}
                className="flex h-10 flex-1 items-center justify-center gap-2 rounded-lg border border-[#2b3160] bg-[#161a33] text-sm font-semibold hover:bg-[#1d2245] disabled:opacity-50"
              >
                <ImagePlus className="h-4 w-4" aria-hidden="true" />
                {busy === 'upload' ? 'Uploading…' : imageUrl ? 'Replace' : 'Upload'}
              </button>
              {screen.image && (
                <button
                  type="button"
                  onClick={() => patchScreen({ image: undefined, dim: undefined })}
                  aria-label="Remove background image"
                  className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#2b3160] bg-[#161a33] text-[#b9c4ff] hover:text-white"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
            {screen.image && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={dimId} className="flex justify-between text-xs text-[#b9c4ff]">
                  <span>Dim image</span>
                  <span>{screen.dim ?? DEFAULT_PROFILE_SCREEN_DIM}%</span>
                </label>
                <input
                  id={dimId}
                  type="range"
                  min={0}
                  max={MAX_PROFILE_SCREEN_DIM}
                  step={5}
                  value={screen.dim ?? DEFAULT_PROFILE_SCREEN_DIM}
                  onChange={(event) => patchScreen({ dim: Number(event.target.value) })}
                  className="w-full accent-[var(--tri-accent)]"
                />
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => onChange({ ...draft, [slot]: undefined })}
            className="flex h-9 items-center justify-center gap-2 self-start rounded-lg px-3 text-xs font-semibold text-[#9aa3c7] hover:bg-[#161a33] hover:text-white"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Reset {SLOT_LABELS[slot].toLowerCase()} screen
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-2 border-t border-[#20264d] px-5 py-4">
        {(saveBlockedReason || error) && (
          <p className={`text-xs ${error ? 'text-danger' : 'text-[#a9b2d8]'}`} role={error ? 'alert' : undefined}>{error ?? saveBlockedReason}</p>
        )}
        <div className="flex gap-2">
          <button type="button" onClick={onCancel} disabled={busy === 'save'} className="h-10 flex-1 rounded-lg border border-[#2b3160] text-sm font-semibold hover:bg-[#161a33]">
            Cancel
          </button>
          <button
            type="button"
            onClick={() => { void save(); }}
            disabled={busy !== null || !!saveBlockedReason}
            className="h-10 flex-1 rounded-lg bg-[var(--tri-accent)] text-sm font-semibold text-[var(--tri-accent-text)] disabled:opacity-50"
          >
            {busy === 'save' ? 'Saving…' : 'Save style'}
          </button>
        </div>
      </div>
    </aside>
  );
}
