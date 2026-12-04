import AsyncStorage from '@react-native-async-storage/async-storage';
import { secureStorage } from '@/lib/storage';

const SECRET_PREFIX = 'catrealm.dm-conversation-secret.';
const INDEX_PREFIX = 'catrealm.dm-conversation-secret-index.';
const UNSCOPED_SECRET_KEY = /^catrealm\.dm-conversation-secret\.[^.]+\.\d+$/;
const ACCOUNT_SCOPED_LEGACY_SECRET_KEY = /^catrealm\.dm-conversation-secret\.[^.]+\.[^.]+\.\d+$/;
const pending = new Map<string, Promise<unknown>>();

function scopedKey(userId: string, deviceId: string, conversationId: string, keyVersion: number): string {
  return `${SECRET_PREFIX}${userId}.${deviceId}.${conversationId}.${keyVersion}`;
}

function indexKey(userId: string): string {
  return `${INDEX_PREFIX}${userId}`;
}

function queueForAccount<T>(userId: string, operation: () => Promise<T>): Promise<T> {
  const previous = pending.get(userId) ?? Promise.resolve();
  const task = previous.catch(() => {}).then(operation);
  const settled = task.then(() => {}, () => {});
  pending.set(userId, settled);
  void settled.then(() => {
    if (pending.get(userId) === settled) pending.delete(userId);
  });
  return task;
}

async function indexedKeys(userId: string): Promise<string[]> {
  try {
    const parsed: unknown = JSON.parse(await AsyncStorage.getItem(indexKey(userId)) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter((key): key is string => typeof key === 'string' && key.startsWith(`${SECRET_PREFIX}${userId}.`))
      : [];
  } catch {
    return [];
  }
}

async function indexSecret(userId: string, key: string): Promise<void> {
  const keys = await indexedKeys(userId);
  if (!keys.includes(key)) await AsyncStorage.setItem(indexKey(userId), JSON.stringify([...keys, key]));
}

export async function saveConversationSecret(userId: string, deviceId: string, conversationId: string, keyVersion: number, secret: string): Promise<void> {
  await queueForAccount(userId, async () => {
    const key = scopedKey(userId, deviceId, conversationId, keyVersion);
    const existing = await secureStorage.get(key);
    if (existing !== null && existing !== secret) {
      throw new Error('A different DM key is already saved for this conversation version. Keep this app’s data and use key recovery.');
    }
    // Record the key name first: SecureStore cannot enumerate entries during
    // sign-out or device replacement. The index contains no secret material.
    await indexSecret(userId, key);
    if (existing === null) await secureStorage.set(key, secret);
    // Older plaintext copies may be the only way to recover a different key
    // from earlier messages. Neither the storage name nor a matching account
    // marker proves that this new active key owns those copies.
  });
}

export async function getConversationSecret(userId: string, deviceId: string, conversationId: string, keyVersion: number): Promise<string | null> {
  // Only a device-scoped SecureStore key is active. Old AsyncStorage copies
  // have no reliable owner or active-key proof and must never be promoted by
  // an ordinary read. The DM key loader will request Central's envelope.
  return secureStorage.get(scopedKey(userId, deviceId, conversationId, keyVersion));
}

export async function getLegacyPlaintextConversationSecretCount(): Promise<number> {
  const keys = await AsyncStorage.getAllKeys();
  return keys.filter(key => UNSCOPED_SECRET_KEY.test(key) || ACCOUNT_SCOPED_LEGACY_SECRET_KEY.test(key)).length;
}

export async function clearConversationSecretsForAccount(userId: string): Promise<void> {
  await queueForAccount(userId, async () => {
    const keys = await indexedKeys(userId);
    await Promise.all(keys.map(key => secureStorage.remove(key)));
    await AsyncStorage.removeItem(indexKey(userId));
    // Sign-out and device rotation cannot determine who owns an old plaintext
    // copy. Keep it for explicit, verified recovery instead of deleting the
    // only surviving key for this or another account on this installation.
  });
}
