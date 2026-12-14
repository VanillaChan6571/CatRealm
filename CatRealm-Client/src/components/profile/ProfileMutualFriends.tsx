import { useEffect, useState } from 'react';
import { AUTH_BASE, createAuthenticatedApi } from '../../lib/authApi';
import { useUIStore } from '../../stores/uiStore';
import { resolveAvatarUrl } from '../../utils/avatar';
import { AvatarImage } from '../ui/AvatarImage';

type MutualFriend = {
  id: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
};

type LoadState = {
  centralId: string;
  attempt: number;
  status: 'loading' | 'ready' | 'error';
  friends: MutualFriend[];
};

function normalizeFriends(value: unknown): MutualFriend[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): MutualFriend[] => {
    if (!item || typeof item !== 'object') return [];
    const friend = item as Record<string, unknown>;
    if (typeof friend.id !== 'string' || !friend.id || typeof friend.username !== 'string' || !friend.username) return [];
    return [{
      id: friend.id,
      username: friend.username,
      displayName: typeof friend.displayName === 'string' ? friend.displayName : null,
      avatar: typeof friend.avatar === 'string' ? friend.avatar : null,
    }];
  });
}

/** Shared Central friends of the viewer and the profile being viewed. */
export function ProfileMutualFriends({ centralId }: { centralId: string }) {
  const openModal = useUIStore((state) => state.openModal);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<LoadState>({ centralId, attempt: 0, status: 'loading', friends: [] });

  useEffect(() => {
    let cancelled = false;
    void createAuthenticatedApi()
      .get(`/api/friends/mutual/${encodeURIComponent(centralId)}`)
      .then((response) => {
        if (!cancelled) setResult({ centralId, attempt, status: 'ready', friends: normalizeFriends(response.data) });
      })
      .catch(() => {
        if (!cancelled) setResult({ centralId, attempt, status: 'error', friends: [] });
      });
    return () => { cancelled = true; };
  }, [centralId, attempt]);

  // A new person's profile can render before the previous request's cleanup.
  const current = result.centralId === centralId && result.attempt === attempt
    ? result
    : { centralId, attempt, status: 'loading', friends: [] } as LoadState;

  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold text-[#b9c4ff]">
        Mutual friends{current.status === 'ready' && current.friends.length > 0 ? ` — ${current.friends.length}` : ''}
      </p>
      {current.status === 'loading' && <p className="text-sm text-[#a9b2d8]" role="status">Loading mutual friends…</p>}
      {current.status === 'error' && (
        <div className="flex items-center gap-2">
          <p className="text-sm text-[#a9b2d8]" role="alert">Could not load mutual friends.</p>
          <button type="button" onClick={() => setAttempt((value) => value + 1)} className="text-sm font-semibold text-[#b9c4ff] hover:text-white">Retry</button>
        </div>
      )}
      {current.status === 'ready' && current.friends.length === 0 && <p className="text-sm text-[#a9b2d8]">No mutual friends yet.</p>}
      {current.status === 'ready' && current.friends.length > 0 && (
        <div className="flex flex-col gap-1">
          {current.friends.map((friend) => {
            const name = friend.displayName || friend.username;
            return (
              <button
                key={friend.id}
                type="button"
                onClick={() => openModal('profileView', { userId: friend.id, profileContext: 'central' })}
                className="flex min-h-11 items-center gap-3 rounded-lg px-2 text-left hover:bg-[#161a33]"
              >
                <AvatarImage
                  src={resolveAvatarUrl(friend.avatar, AUTH_BASE, 'central')}
                  alt=""
                  size={32}
                  className="h-8 w-8 shrink-0 rounded-full object-cover"
                  fallback={<span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#2b3160] text-xs font-bold text-white">{name.charAt(0).toUpperCase()}</span>}
                />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-[#e8ebff]">{name}</span>
                  {friend.displayName && <span className="block truncate text-xs text-[#a9b2d8]">@{friend.username}</span>}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
