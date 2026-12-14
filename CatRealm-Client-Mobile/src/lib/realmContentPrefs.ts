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
import { createAuthenticatedApi } from '@/lib/api';
import { captureAccountSession } from '@/lib/accountSession';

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

async function loadCentralPrefs(session: ReturnType<typeof captureAccountSession>): Promise<Prefs | undefined> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!session.isSameSession()) return undefined;
    const token = captureAccountSession().token;
    if (!token) return undefined;
    const saved = pendingSavedCentralPrefs;
    pendingSavedCentralPrefs = null;
    if (saved?.token === token && Date.now() - saved.at < SAVED_PREFS_REUSE_MS) return saved.prefs;
    try {
      const prefs = (await createAuthenticatedApi().get<Prefs>(PREFS_PATH, { timeout: 10_000 })).data;
      if (!session.isSameSession()) return undefined;
      return prefs;
    } catch (error) {
      // Central's API client cancels an in-flight response when its bearer token
      // rotates. A refreshed token for the same session can make a new request.
      if (!session.isSameSession() || captureAccountSession().token === token || attempt === 1) throw error;
    }
  }
  return undefined;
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
  return (await verifyRealmNsfwPrefsFromCentral(serverUrl, serverToken, centralPrefs)) === true;
}

/** null means the Realm's preference could not be verified. */
export async function verifyRealmNsfwPrefsFromCentral(
  serverUrl: string,
  serverToken: string | null | undefined,
  centralPrefs?: Prefs,
): Promise<boolean | null> {
  const session = captureAccountSession();
  if (session.user?.accountType !== 'central' || !session.token || !serverToken) return null;
  const revision = preferenceRevision;
  return queueRealmWrite(`${session.user.id}|${serverUrl}`, async () => {
    if (!session.isSameSession() || revision !== preferenceRevision) return null;
    try {
      const central = centralPrefs ?? await loadCentralPrefs(session);
      if (!central || typeof central.allowNsfw !== 'boolean' || !session.isSameSession()
        || revision !== preferenceRevision) return null;

      const headers = { Authorization: `Bearer ${serverToken}`, 'X-CatRealm-Client': 'mobile' };
      const realm = (await axios.get<Prefs>(`${serverUrl}${PREFS_PATH}`, { headers, timeout: 10_000 })).data ?? {};
      if (!session.isSameSession() || revision !== preferenceRevision) return null;
      if (nsfwSignature(realm) === nsfwSignature(central)) return false;

      // PUT replaces the Realm's whole record, so keep its other settings and
      // change only the NSFW values.
      const next: Prefs = { ...realm };
      for (const key of NSFW_PREF_KEYS) next[key] = central[key] === true;
      await axios.put(`${serverUrl}${PREFS_PATH}`, next, { headers, timeout: 10_000 });
      if (!session.isSameSession() || revision !== preferenceRevision) return null;
      return true;
    } catch {
      return null;
    }
  });
}
