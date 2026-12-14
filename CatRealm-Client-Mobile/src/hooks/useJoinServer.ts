import { useCallback, useState } from 'react';
import { useServerStore } from '@/stores/serverStore';
import { acceptInvite } from '@/lib/serverDirectory';
import { useOpenServer } from './useOpenServer';

/**
 * Resolve the Realm URL, then join with the invite code so the Realm can
 * validate and consume it after a successful join.
 */
export function useJoinServer() {
  const openServer = useOpenServer();
  const [joiningKey, setJoiningKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const join = useCallback(async ({ serverUrl, inviteCode }: { serverUrl?: string; inviteCode?: string | null }) => {
    const key = inviteCode ?? serverUrl ?? '';
    setJoiningKey(key);
    setError(null);
    try {
      const url = inviteCode ? await acceptInvite(inviteCode, serverUrl) : serverUrl;
      if (!url) throw new Error('Enter a server address.');
      const serverId = await useServerStore.getState().addServer(url, { inviteCode });
      const server = useServerStore.getState().byId(serverId);
      if (server) await openServer(server);
      return true;
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Failed to join this server.');
      return false;
    } finally {
      setJoiningKey(null);
    }
  }, [openServer]);

  return { join, joiningKey, error, clearError: () => setError(null) };
}
