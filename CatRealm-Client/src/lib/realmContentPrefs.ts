/**
 * Keeps a Realm's NSFW preference row in step with the Central account.
 *
 * Each Realm decides which NSFW channels to send from its own copy of the
 * user's Content & Social preferences. That copy is written when the Realm is
 * joined and when the setting is changed while that Realm is open, so a Realm
 * joined earlier, joined from another device, or closed during a change keeps
 * an old value and hides NSFW channels the user has allowed.
 */

import axios from 'axios';
import { createAuthenticatedApi } from './authApi';
import { useAuthStore } from '../stores/authStore';
import { decodeToken } from '../utils/token';

export const NSFW_PREF_KEYS = ['allowNsfw', 'nsfwLewds', 'nsfwBlood', 'nsfwGore'] as const;
type NsfwKey = (typeof NSFW_PREF_KEYS)[number];
type Prefs = Partial<Record<NsfwKey, boolean>> & Record<string, unknown>;

const PREFS_PATH = '/api/profile/content-social-preferences';

// Use a just-saved Central record once. Other opens read Central again so a
// change made on another device is not overwritten with an old cached value.
const SAVED_PREFS_REUSE_MS = 30_000;
let pendingSavedCentralPrefs: { token: string; prefs: Prefs; at: number } | null = null;
let preferenceRevision = 0;
const realmWriteQueues = new Map<string, Promise<void>>();

function queueRealmWrite<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = realmWriteQueues.get(key) ?? Promise.resolve();
  const result = previous.then(work, work);
  const settled = result.then(() => {}, () => {});
  realmWriteQueues.set(key, settled);
  void settled.then(() => {
    if (realmWriteQueues.get(key) === settled) realmWriteQueues.delete(key);
  });
  return result;
}

/** The signed-in Central session, and a check that it is still the same one. */
function captureAccountSession() {
  const snapshot = useAuthStore.getState();
  const token = typeof snapshot.token === 'string' ? snapshot.token : null;
  const sessionId = token ? decodeToken(token)?.sid : null;
  return {
    user: snapshot.user,
    token,
    isCurrent: () => {
      const current = useAuthStore.getState();
      if (current.user?.accountType !== 'central' || current.user.id !== snapshot.user?.id
        || current.syncKey !== snapshot.syncKey || !current.token || !token) return false;
      const currentSessionId = decodeToken(current.token)?.sid;
      return sessionId && currentSessionId
        ? sessionId === currentSessionId
        : current.token === token;
    },
  };
}

function nsfwSignature(prefs: Prefs): string {
  return NSFW_PREF_KEYS.map((key) => (prefs[key] === true ? '1' : '0')).join('');
}

/**
 * Call after the setting changes on Central. Passing the saved record lets the
 * next Realm opened compare against it without fetching it again.
 */
export function forgetRealmContentPrefsSync(savedCentralPrefs?: Prefs): void {
  preferenceRevision += 1;
  const token = captureAccountSession().token;
  pendingSavedCentralPrefs = savedCentralPrefs && token
    ? { token, prefs: savedCentralPrefs, at: Date.now() } : null;
}

/** Finish an older Realm preference write before saving a newer full record. */
export async function waitForRealmNsfwSync(serverUrl: string): Promise<void> {
  const session = captureAccountSession();
  if (!session.user?.id) return;
  await realmWriteQueues.get(`${session.user.id}|${serverUrl}`);
}

async function loadCentralPrefs(token: string): Promise<Prefs | undefined> {
  const saved = pendingSavedCentralPrefs;
  pendingSavedCentralPrefs = null;
  if (saved?.token === token && Date.now() - saved.at < SAVED_PREFS_REUSE_MS) return saved.prefs;
  return (await createAuthenticatedApi().get<Prefs>(PREFS_PATH)).data;
}

/**
 * Copies Central's NSFW values to the Realm if they differ. Resolves to true
 * when the Realm was changed, so the caller can refresh its channel list.
 * Never throws: a Realm that can't be reached keeps its old value until the
 * next time it is opened.
 */
export async function syncRealmNsfwPrefsFromCentral(
  serverUrl: string,
  serverToken: string | null | undefined,
  centralPrefs?: Prefs,
): Promise<boolean> {
  const session = captureAccountSession();
  if (session.user?.accountType !== 'central' || !session.token || !serverToken) return false;
  const revision = preferenceRevision;
  return queueRealmWrite(`${session.user.id}|${serverUrl}`, async () => {
    if (!session.isCurrent() || revision !== preferenceRevision) return false;
    try {
      const central = centralPrefs ?? await loadCentralPrefs(session.token!);
      if (!central || typeof central.allowNsfw !== 'boolean' || !session.isCurrent()
        || revision !== preferenceRevision) return false;
      const wanted = nsfwSignature(central);

      const headers = { Authorization: `Bearer ${serverToken}` };
      const realm = (await axios.get<Prefs>(`${serverUrl}${PREFS_PATH}`, { headers, timeout: 10_000 })).data ?? {};
      if (!session.isCurrent() || revision !== preferenceRevision) return false;
      if (nsfwSignature(realm) === wanted) return false;

      // PUT replaces the Realm's whole record, so keep its other settings and
      // change only the NSFW values.
      const next: Prefs = { ...realm };
      for (const key of NSFW_PREF_KEYS) next[key] = central[key] === true;
      await axios.put(`${serverUrl}${PREFS_PATH}`, next, { headers, timeout: 10_000 });
      if (!session.isCurrent() || revision !== preferenceRevision) return false;
      return true;
    } catch {
      return false;
    }
  });
}
