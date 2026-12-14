type ThumbnailSource = {
  url?: string | null;
  name?: string | null;
  mime?: string | null;
  type?: string | null;
  thumbnailUrl?: string | null;
  thumbnail_url?: string | null;
};

function isGif(mime: string | null | undefined, ...paths: Array<string | null | undefined>): boolean {
  if (mime?.toLowerCase() === 'image/gif') return true;
  return paths.some((value) => !!value && /\.gif$/i.test(value.split(/[?#]/)[0]));
}

/**
 * The thumbnail to show instead of the original, or null to show the
 * original. Server thumbnails are a single still WebP frame, so a GIF keeps
 * its animation only in the original file and never uses its thumbnail.
 * (Servers also stop generating thumbnails for animated images.)
 */
export function attachmentThumbnailUrl(
  attachment: ThumbnailSource | null | undefined,
  enabled: boolean,
  fallback: { mime?: string | null; url?: string | null } = {},
): string | null {
  if (!enabled || !attachment) return null;
  const thumbnail = attachment.thumbnailUrl ?? attachment.thumbnail_url ?? null;
  if (!thumbnail) return null;
  const mime = attachment.mime ?? attachment.type ?? fallback.mime ?? null;
  if (isGif(mime, attachment.url, attachment.name, fallback.url)) return null;
  return thumbnail;
}
