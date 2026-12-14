import { useCallback } from 'react';
import axios, { type AxiosInstance } from 'axios';
import { createApi } from '@/lib/api';
import { captureAccountSession } from '@/lib/accountSession';
import { useAuthStore } from '@/stores/authStore';
import { useServerStore } from '@/stores/serverStore';

export interface RealmApiHandle {
  api: AxiosInstance;
  serverUrl: string;
  token: string;
  /** False once the account, its session or this Realm's address changed. */
  isCurrent: () => boolean;
}

/** The Realm's own error text, or a plain fallback. */
export function realmErrorMessage(error: unknown, fallback: string): string {
  if (axios.isAxiosError(error)) {
    const message = (error.response?.data as { error?: unknown } | undefined)?.error;
    if (typeof message === 'string' && message) return message;
    if (error.response?.status === 403) return 'You do not have permission to do that on this Realm.';
    if (!error.response) return 'Could not reach this Realm. Check your connection.';
  }
  return fallback;
}

/**
 * Resolves an API client signed in to one Realm: a Central account uses that
 * Realm's own token (refreshed when missing), a local account its auth token.
 */
export function useRealmApi(serverId: string | undefined) {
  const refreshRealmToken = useServerStore((state) => state.refreshCentralRealmToken);
  return useCallback(async (): Promise<RealmApiHandle> => {
    const session = captureAccountSession();
    const server = serverId ? useServerStore.getState().byId(serverId) : undefined;
    if (!server) throw new Error('This Realm is no longer in your list.');
    const isCentral = session.user?.accountType === 'central';
    let token = (isCentral ? server.token : useAuthStore.getState().token) ?? '';
    if (!token && isCentral) token = (await refreshRealmToken(server.id)) ?? '';
    if (!token) throw new Error('Not signed in to this Realm.');
    const serverUrl = server.url;
    const isCurrent = () => session.isCurrent() && useServerStore.getState().byId(server.id)?.url === serverUrl;
    if (!isCurrent()) throw new Error('Your account or Realm changed. Open Realm settings again.');
    return { api: createApi(serverUrl, token), serverUrl, token, isCurrent };
  }, [serverId, refreshRealmToken]);
}
