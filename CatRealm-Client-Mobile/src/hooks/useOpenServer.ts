import { useCallback } from 'react';
import { useRouter } from 'expo-router';
import { createApi } from '@/lib/api';
import { useServerStore, type MobileServer } from '@/stores/serverStore';
import { useChannelStore } from '@/stores/channelStore';
import { captureAccountSession } from '@/lib/accountSession';
import type { Category, Channel } from '@/types';

/**
 * Make a server active and open its remembered channel, or its first
 * non-voice channel, loading the channel list first if needed.
 */
export function useOpenServer() {
  const router = useRouter();
  return useCallback(async (server: MobileServer) => {
    const session = captureAccountSession();
    await useServerStore.getState().setActiveServer(server.id);
    const state = useServerStore.getState();
    if (!session.isSameSession() || state.activeServerId !== server.id
      || state.realmChannelSyncPending === server.id || state.realmChannelSyncFailed === server.id) return;
    const currentServer = state.byId(server.id);
    if (!currentServer) return;
    let serverChannels = state.channels[server.id] ?? [];
    if (serverChannels.length === 0) {
      const api = createApi(currentServer.url, currentServer.token || undefined);
      const [channelsRes, categoriesRes] = await Promise.all([
        api.get<Channel[]>('/api/channels'),
        api.get<Category[]>('/api/categories'),
      ]);
      const latest = useServerStore.getState();
      if (!session.isSameSession() || latest.activeServerId !== server.id
        || latest.realmChannelSyncPending === server.id || latest.realmChannelSyncFailed === server.id
        || latest.byId(server.id)?.url !== currentServer.url
        || latest.byId(server.id)?.token !== currentServer.token) return;
      serverChannels = channelsRes.data ?? [];
      latest.setChannels(server.id, serverChannels);
      latest.setCategories(server.id, categoriesRes.data ?? []);
    }

    const ready = useServerStore.getState();
    if (!session.isSameSession() || ready.activeServerId !== server.id
      || ready.realmChannelSyncPending === server.id || ready.realmChannelSyncFailed === server.id
      || ready.byId(server.id)?.url !== currentServer.url
      || ready.byId(server.id)?.token !== currentServer.token) return;

    const rememberedChannelId = useChannelStore.getState().lastChannelByServer[server.id] ?? null;
    const verifiedRememberedChannelId = serverChannels.some((channel) => channel.id === rememberedChannelId)
      ? rememberedChannelId : null;
    const firstChannelId =
      serverChannels
        .slice()
        .sort((a, b) => a.position - b.position)
        .find((channel) => channel.type !== 'voice')?.id ??
      serverChannels[0]?.id ??
      null;
    const targetChannelId = verifiedRememberedChannelId || firstChannelId;
    if (targetChannelId) {
      router.replace({
        pathname: '/server/[serverId]/channel/[channelId]',
        params: { serverId: server.id, channelId: targetChannelId },
      });
    }
  }, [router]);
}
