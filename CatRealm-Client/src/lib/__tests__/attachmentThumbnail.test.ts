import { describe, expect, it } from 'vitest';
import { attachmentThumbnailUrl } from '../attachmentThumbnail';

const thumb = '/ugc/images/thumbs/abc.webp';

describe('attachmentThumbnailUrl', () => {
  it('uses the thumbnail for still images only when thumbnailing is on', () => {
    const png = { url: '/ugc/images/abc.png', type: 'image/png', thumbnailUrl: thumb };
    expect(attachmentThumbnailUrl(png, true)).toBe(thumb);
    expect(attachmentThumbnailUrl(png, false)).toBeNull();
    expect(attachmentThumbnailUrl({ ...png, thumbnailUrl: null, thumbnail_url: thumb }, true)).toBe(thumb);
    expect(attachmentThumbnailUrl({ url: '/x.png', type: 'image/png' }, true)).toBeNull();
  });

  it('never swaps a GIF for its still-frame thumbnail', () => {
    expect(attachmentThumbnailUrl({ url: '/ugc/images/abc.gif', mime: 'image/gif', thumbnailUrl: thumb }, true)).toBeNull();
    // Detected from the file name or URL when the type is missing or generic.
    expect(attachmentThumbnailUrl({ url: '/ugc/images/abc.GIF?v=2', thumbnailUrl: thumb }, true)).toBeNull();
    expect(attachmentThumbnailUrl({ url: '/blob', name: 'party.gif', type: 'application/octet-stream', thumbnailUrl: thumb }, true)).toBeNull();
    expect(attachmentThumbnailUrl({ url: '/blob', thumbnailUrl: thumb }, true, { mime: 'image/gif' })).toBeNull();
    expect(attachmentThumbnailUrl({ url: '/blob', thumbnailUrl: thumb }, true, { url: '/uploads/dms/x.gif' })).toBeNull();
  });
});
