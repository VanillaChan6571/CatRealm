// YouTube/Twitch link helpers for the profile's Socials card: URL parsing,
// channel metadata from Central, and Central's Google-backed verification.
import axios from 'axios';
import type { SocialProfileConfig } from '../types';
import { openExternalUrl } from '../utils/externalLinks';

export type SocialProfileLink = NonNullable<SocialProfileConfig['links']>[number];

type CentralApi = {
  get: (url: string, config?: { params?: Record<string, string> }) => Promise<{ data: unknown }>;
  post: (url: string, body?: unknown) => Promise<{ data: unknown }>;
};

export function normalizeHttpUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return null;
  try {
    new URL(trimmed);
    return trimmed;
  } catch {
    return null;
  }
}

/** A channel URL in one of YouTube's forms, made canonical. */
export function parseYouTubeChannelUrl(value: string): { label: string | null; canonicalUrl: string } | null {
  const normalizedUrl = normalizeHttpUrl(value);
  if (!normalizedUrl) return null;
  try {
    const url = new URL(normalizedUrl);
    const host = url.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
    if (host !== 'youtube.com') return null;
    const [kind, rawValue] = url.pathname.split('/').filter(Boolean);
    if (!kind) return null;
    if (kind.startsWith('@')) return { label: kind, canonicalUrl: `https://www.youtube.com/${kind}` };
    if ((kind === 'c' || kind === 'user') && rawValue) return { label: rawValue, canonicalUrl: `https://www.youtube.com/${kind}/${rawValue}` };
    if (kind === 'channel' && rawValue) return { label: null, canonicalUrl: `https://www.youtube.com/channel/${rawValue}` };
    return null;
  } catch {
    return null;
  }
}

export function isTwitchChannelUrl(value: string): boolean {
  const normalizedUrl = normalizeHttpUrl(value);
  if (!normalizedUrl) return false;
  try {
    const url = new URL(normalizedUrl);
    const host = url.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
    return host === 'twitch.tv' && url.pathname.split('/').filter(Boolean).length > 0;
  } catch {
    return false;
  }
}

export async function fetchYouTubeMetadata(api: CentralApi, channelUrl: string): Promise<Pick<SocialProfileLink, 'label' | 'image' | 'banner'> | null> {
  const res = await api.get('/api/profile/social-metadata/youtube', { params: { url: channelUrl } });
  if (!res.data || typeof res.data !== 'object') return null;
  const data = res.data as Record<string, unknown>;
  if (data.found !== true) return null;
  const label = typeof data.label === 'string' ? data.label : null;
  const image = typeof data.image === 'string' ? data.image : null;
  const banner = typeof data.banner === 'string' ? data.banner : null;
  return label || image || banner ? { label, image, banner } : null;
}

const delay = (ms: number) => new Promise((resolve) => { window.setTimeout(resolve, ms); });

export type YouTubeVerifyResult =
  | { status: 'verified'; link: SocialProfileLink }
  | { status: 'pending' | 'failed' | 'unavailable'; message: string };

/**
 * Opens Google sign-in in the browser and waits (up to ~3 minutes) for Central
 * to confirm the signed-in account owns the channel.
 */
export async function verifyYouTubeChannel(api: CentralApi, canonicalUrl: string, onWaiting: () => void): Promise<YouTubeVerifyResult> {
  try {
    const start = (await api.post('/api/profile/social-links/youtube/verify/start', { url: canonicalUrl })).data as Record<string, unknown>;
    const authUrl = typeof start.authUrl === 'string' ? start.authUrl : null;
    const verificationId = typeof start.verificationId === 'string' ? start.verificationId : null;
    if (!authUrl || !verificationId) return { status: 'failed', message: 'Could not start YouTube link verification.' };

    await openExternalUrl(authUrl);
    onWaiting();
    for (let attempt = 0; attempt < 90; attempt += 1) {
      await delay(2000);
      const status = (await api.get(`/api/profile/social-links/youtube/verify/${encodeURIComponent(verificationId)}/status`)).data as Record<string, unknown>;
      if (status.status === 'verified') {
        return {
          status: 'verified',
          link: {
            type: 'youtube',
            url: typeof status.url === 'string' ? status.url : canonicalUrl,
            label: typeof status.label === 'string' ? status.label : null,
            image: typeof status.image === 'string' ? status.image : null,
            banner: typeof status.banner === 'string' ? status.banner : null,
            verified: true,
          },
        };
      }
      if (status.status === 'failed' || status.expired === true) {
        return { status: 'failed', message: typeof status.error === 'string' ? status.error : 'YouTube link verification failed.' };
      }
    }
    return { status: 'pending', message: 'Verification is still pending. Try again after finishing Google sign-in.' };
  } catch (err) {
    if (axios.isAxiosError(err) && err.response?.status === 404) {
      return { status: 'unavailable', message: 'YouTube verification is not available on this server yet.' };
    }
    const message = axios.isAxiosError(err) ? err.response?.data?.error : null;
    return { status: 'failed', message: message || 'Could not start YouTube link verification.' };
  }
}

/** Whether the draft links are complete enough to save; returns the problem otherwise. */
export function socialLinksProblem(links: SocialProfileLink[]): string | null {
  for (const link of links) {
    if (link.type === 'youtube' && !parseYouTubeChannelUrl(link.url)) {
      return 'Use a YouTube channel link, like https://youtube.com/@catrealm.';
    }
    if (link.type === 'twitch' && !isTwitchChannelUrl(link.url)) {
      return 'Use a Twitch channel link, like https://twitch.tv/catrealm.';
    }
  }
  return null;
}

export function normalizedLinksForSave(links: SocialProfileLink[]): SocialProfileLink[] {
  const saved: SocialProfileLink[] = [];
  for (const link of links) {
    const url = normalizeHttpUrl(link.url);
    if (!url) continue;
    if (link.type === 'twitch') {
      saved.push({ type: 'twitch', url });
      continue;
    }
    const parsed = parseYouTubeChannelUrl(url);
    if (parsed) saved.push({ ...link, url: parsed.canonicalUrl, label: link.label?.trim() || null });
  }
  return saved;
}
