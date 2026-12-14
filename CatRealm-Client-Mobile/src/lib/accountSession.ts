import { useAuthStore } from '@/stores/authStore';

let generation = 0;

function centralSessionId(token: string | null): string | null {
  if (!token) return null;
  try {
    const encoded = token.split('.')[1]?.replace(/-/g, '+').replace(/_/g, '/');
    if (!encoded) return null;
    const payload = JSON.parse(atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, '=')));
    return typeof payload?.sid === 'string' ? payload.sid : null;
  } catch {
    return null;
  }
}

/** Invalidate asynchronous work even when signing back into the same account. */
export function invalidateAccountSession() {
  generation += 1;
}

export function captureAccountSession() {
  const snapshot = useAuthStore.getState();
  const capturedGeneration = generation;
  const capturedSessionId = centralSessionId(snapshot.token);
  return {
    ...snapshot,
    // Central can rotate its access token during an API request without
    // changing the signed-in account or its encrypted Realm list key.
    isSameSession: () => {
      const current = useAuthStore.getState();
      return generation === capturedGeneration
        && current.user?.id === snapshot.user?.id
        && current.user?.accountType === snapshot.user?.accountType
        && current.syncKey === snapshot.syncKey
        && !!snapshot.token
        && !!current.token
        && (capturedSessionId
          ? centralSessionId(current.token) === capturedSessionId
          : current.token === snapshot.token);
    },
    isCurrent: () => {
      const current = useAuthStore.getState();
      return generation === capturedGeneration
        && current.user?.id === snapshot.user?.id
        && current.token === snapshot.token
        && current.syncKey === snapshot.syncKey;
    },
  };
}
