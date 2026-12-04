import type { Socket } from 'socket.io-client';

const RETRY_DELAY_MS = 30_000;
const CREDENTIAL_ERRORS = ['Invalid token', 'No token', 'Central Realm authorization expired'];

// Socket.IO does not automatically reconnect after a server-forced disconnect
// or an authentication rejection. A fresh Realm token must come from Central.
export function attachCentralRealmSocketRecovery(
  socket: Pick<Socket, 'on' | 'off'>,
  refreshToken: () => Promise<string | null>,
): () => void {
  let disposed = false;
  let refreshing = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  const recover = async () => {
    if (disposed || refreshing || retry) return;
    refreshing = true;
    let token: string | null = null;
    try {
      token = await refreshToken();
    } catch {
      // A temporary Central outage can be retried while this Realm is active.
    } finally {
      refreshing = false;
    }
    if (!token && !disposed && !retry) {
      retry = setTimeout(() => {
        retry = null;
        void recover();
      }, RETRY_DELAY_MS);
    }
  };
  const onDisconnect = (reason: string) => {
    if (reason === 'io server disconnect') void recover();
  };
  const onConnectError = (error: Error) => {
    if (CREDENTIAL_ERRORS.some((reason) => error.message.includes(reason))) void recover();
  };
  socket.on('disconnect', onDisconnect);
  socket.on('connect_error', onConnectError);
  return () => {
    disposed = true;
    if (retry) clearTimeout(retry);
    socket.off('disconnect', onDisconnect);
    socket.off('connect_error', onConnectError);
  };
}
