import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { openDB } from 'idb';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { clearAllDMStorage, getMessagesByConversation, initDMStorage, saveMessage } from '../dmStorage';

beforeEach(() => {
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: new IDBFactory() });
  localStorage.clear();
});
afterEach(async () => { await clearAllDMStorage('bob'); });

it('clears only the signed-out account DM database', async () => {
  await initDMStorage('alice');
  await initDMStorage('bob');
  await clearAllDMStorage('alice');
  const names = (await indexedDB.databases()).map(database => database.name);
  expect(names).not.toContain('catrealm-dms-v2-alice');
  expect(names).toContain('catrealm-dms-v2-bob');
});

it('does not leave a stale account database active after overlapping opens', async () => {
  await Promise.all([initDMStorage('alice'), initDMStorage('bob')]);
  await clearAllDMStorage('alice');
  const names = (await indexedDB.databases()).map(database => database.name);
  expect(names).not.toContain('catrealm-dms-v2-alice');
  expect(names).toContain('catrealm-dms-v2-bob');
});

it('never reads a legacy cache even when an older tab repopulates it', async () => {
  const message = {
    id: 'old-message', conversationId: 'conversation', senderId: 'bob', recipientId: 'alice',
    text: 'old cached plaintext', createdAt: 1, delivered: true, read: true,
  };
  const olderTab = await openDB('catrealm-dms-alice', 2, {
    upgrade(db) { db.createObjectStore('messages', { keyPath: 'id' }); },
  });
  await olderTab.put('messages', message);

  await initDMStorage('alice');
  expect(await getMessagesByConversation('conversation')).toEqual([]);

  await olderTab.put('messages', { ...message, id: 'refilled-message' });
  expect(await getMessagesByConversation('conversation')).toEqual([]);

  await saveMessage({ ...message, id: 'current-message', text: 'current V2 text' });
  await initDMStorage('alice');
  expect((await getMessagesByConversation('conversation')).map((item) => item.id)).toEqual(['current-message']);
  olderTab.close();
  await clearAllDMStorage('alice');
});
