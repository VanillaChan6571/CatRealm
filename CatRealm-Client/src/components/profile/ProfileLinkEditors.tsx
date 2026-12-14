import { useId, useState } from 'react';
import { BadgeCheck, Loader2 } from 'lucide-react';
import type { SocialProfileConfig } from '../../types';
import { createAuthenticatedApi } from '../../lib/authApi';
import { useServerStore } from '../../stores/serverStore';
import {
  fetchYouTubeMetadata,
  parseYouTubeChannelUrl,
  verifyYouTubeChannel,
  type SocialProfileLink,
} from '../../lib/socialLinks';

type FavoriteRealm = NonNullable<SocialProfileConfig['favoriteRealm']>;

const inputClass = 'w-full rounded-lg border border-[#2b3160] bg-[#0f1226] px-2.5 py-2 text-sm text-[#e8ebff] placeholder:text-[#6f789f] focus:border-[#6c63ff] focus:outline-none';
const smallButton = 'flex h-9 items-center justify-center gap-1.5 rounded-lg border border-[#2b3160] bg-[#0f1226] px-3 text-xs font-semibold text-[#dfe4ff] hover:bg-[#1a1f40] disabled:opacity-50';

/**
 * YouTube and Twitch fields for the Socials card in customize mode. Editing a
 * YouTube URL clears its verification; Verify re-checks ownership with Google.
 */
export function SocialLinksEditor({ links, onChange, disabled }: {
  links: SocialProfileLink[];
  onChange: (links: SocialProfileLink[]) => void;
  /** Network actions (details, verify) need a Central account. */
  disabled: boolean;
}) {
  const id = useId();
  const youtube = links.find((link) => link.type === 'youtube');
  const twitch = links.find((link) => link.type === 'twitch');
  const [busy, setBusy] = useState<'details' | 'verify' | null>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

  const setLink = (type: 'youtube' | 'twitch', next: SocialProfileLink | null) => {
    const others = links.filter((link) => link.type !== type);
    const ordered = next ? [...others, next] : others;
    // Keep YouTube first, as Central stores at most these two.
    onChange(ordered.sort((a, b) => (a.type === b.type ? 0 : a.type === 'youtube' ? -1 : 1)));
  };

  const setYouTubeUrl = (url: string) => {
    setNotice(null);
    // A new URL is a different channel: drop its name, art and verification.
    setLink('youtube', url.trim() ? { type: 'youtube', url, label: null, image: null, banner: null, verified: null } : null);
  };

  const loadDetails = async () => {
    const parsed = youtube ? parseYouTubeChannelUrl(youtube.url) : null;
    if (!youtube || !parsed) {
      setNotice({ text: 'Enter a YouTube channel link first, like https://youtube.com/@catrealm.', error: true });
      return;
    }
    setBusy('details');
    setNotice(null);
    try {
      const meta = await fetchYouTubeMetadata(createAuthenticatedApi(), parsed.canonicalUrl);
      setLink('youtube', {
        ...youtube,
        url: parsed.canonicalUrl,
        label: meta?.label ?? youtube.label ?? parsed.label,
        image: meta?.image ?? youtube.image ?? null,
        banner: meta?.banner ?? youtube.banner ?? null,
      });
      setNotice({ text: meta ? 'Channel details loaded.' : 'Channel name filled from the link; YouTube shared no picture.' });
    } catch {
      setNotice({ text: 'Could not load channel details. You can still save the link.', error: true });
    } finally {
      setBusy(null);
    }
  };

  const verify = async () => {
    const parsed = youtube ? parseYouTubeChannelUrl(youtube.url) : null;
    if (!parsed) {
      setNotice({ text: 'Enter a YouTube channel link before verifying.', error: true });
      return;
    }
    setBusy('verify');
    setNotice(null);
    const result = await verifyYouTubeChannel(createAuthenticatedApi(), parsed.canonicalUrl, () => {
      setNotice({ text: 'Finish YouTube sign-in in your browser to verify this link.' });
    });
    if (result.status === 'verified') {
      setLink('youtube', result.link);
      setNotice({ text: 'Verified. Save cards to keep it.' });
    } else {
      setNotice({ text: result.message, error: result.status === 'failed' });
    }
    setBusy(null);
  };

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-yt`} className="flex items-center gap-1.5 text-xs font-semibold text-[#b9c4ff]">
          YouTube channel
          {youtube?.verified && <BadgeCheck className="h-3.5 w-3.5 text-[#5bd3a0]" aria-label="Verified" />}
        </label>
        <input
          id={`${id}-yt`}
          className={inputClass}
          value={youtube?.url ?? ''}
          placeholder="https://youtube.com/@yourchannel"
          onChange={(event) => setYouTubeUrl(event.target.value)}
        />
        {youtube && (
          <>
            <label htmlFor={`${id}-yt-label`} className="sr-only">YouTube channel name</label>
            <input
              id={`${id}-yt-label`}
              className={inputClass}
              value={youtube.label ?? ''}
              maxLength={80}
              placeholder="Channel name (optional)"
              onChange={(event) => setLink('youtube', { ...youtube, label: event.target.value || null })}
            />
            <div className="flex gap-2">
              <button type="button" className={smallButton} onClick={() => { void loadDetails(); }} disabled={disabled || busy !== null}>
                {busy === 'details' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                Fetch details
              </button>
              {!youtube.verified && (
                <button type="button" className={smallButton} onClick={() => { void verify(); }} disabled={disabled || busy !== null}>
                  {busy === 'verify' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  Verify with Google
                </button>
              )}
            </div>
          </>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-tw`} className="text-xs font-semibold text-[#b9c4ff]">Twitch channel</label>
        <input
          id={`${id}-tw`}
          className={inputClass}
          value={twitch?.url ?? ''}
          placeholder="https://twitch.tv/yourchannel"
          onChange={(event) => setLink('twitch', event.target.value.trim() ? { type: 'twitch', url: event.target.value } : null)}
        />
      </div>

      {notice && <p className={`text-xs ${notice.error ? 'text-danger' : 'text-[#a9b2d8]'}`} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
    </div>
  );
}

function compareRealmUrl(value: string | null | undefined) {
  return (value ?? '').trim().replace(/\/+$/, '').toLowerCase();
}

/** Picks the favorite realm from the realms the owner has joined. */
export function FavoriteRealmPicker({ value, onChange }: {
  value: FavoriteRealm | null | undefined;
  onChange: (realm: FavoriteRealm | null) => void;
}) {
  const id = useId();
  const servers = useServerStore((s) => s.servers);
  const selectedKey = compareRealmUrl(value?.url);
  const known = servers.some((server) => compareRealmUrl(server.url) === selectedKey);

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-xs font-semibold text-[#b9c4ff]">Realm</label>
      <select
        id={id}
        className={inputClass}
        value={value ? selectedKey : ''}
        onChange={(event) => {
          const server = servers.find((entry) => compareRealmUrl(entry.url) === event.target.value);
          if (!server) {
            onChange(event.target.value === selectedKey && value ? value : null);
            return;
          }
          onChange({
            name: server.name || server.info?.name || new URL(server.url).hostname,
            url: server.url,
            icon: server.info?.serverIcon ?? server.icon ?? null,
            banner: server.info?.serverBanner ?? null,
          });
        }}
      >
        <option value="">None</option>
        {value && !known && <option value={selectedKey}>{value.name} (not joined)</option>}
        {servers.map((server) => (
          <option key={server.url} value={compareRealmUrl(server.url)}>
            {server.name || server.info?.name || server.url}
          </option>
        ))}
      </select>
      {servers.length === 0 && <p className="text-xs text-[#9aa3c7]">Join a realm to pick it here.</p>}
    </div>
  );
}
