// 36px theme icons for Settings → Appearance. Art lives in public/themes/ (64x64 PNGs);
// DarkCat, the default theme, reuses the app icon.

type ThemeIconId = 'dark-cat' | 'angel-cat' | 'midnight-cat' | 'retro-discord' | 'apple-glass';

const ICON_FILES: Record<ThemeIconId, string> = {
  'dark-cat': 'favicon-96x96.png',
  'angel-cat': 'themes/angel-cat.png',
  'midnight-cat': 'themes/midnight-cat.png',
  'retro-discord': 'themes/retro-discord.png',
  'apple-glass': 'themes/glass-cat.png',
};

function themeIconSrc(theme: ThemeIconId) {
  const base = import.meta.env.BASE_URL || '/';
  return `${base}${ICON_FILES[theme]}`;
}

export function ThemeIcon({ theme }: { theme: ThemeIconId }) {
  // The app icon has a transparent background; sit it on DarkCat's deepest purple.
  const backdrop = theme === 'dark-cat' ? ' bg-[#1e1133]' : '';
  return (
    <img
      src={themeIconSrc(theme)}
      alt=""
      aria-hidden="true"
      width={36}
      height={36}
      draggable={false}
      className={`h-9 w-9 shrink-0 rounded-xl border border-border object-cover${backdrop}`}
    />
  );
}
