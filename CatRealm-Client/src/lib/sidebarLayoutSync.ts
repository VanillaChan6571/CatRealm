/**
 * Account-scoped sidebar and taskbar sync. Central stores an encrypted document
 * and a revision; devices merge local edits against the latest revision.
 * DM pins keep using their shared desktop/mobile endpoint.
 */
import axios from 'axios';
import { useSidebarLayoutStore } from '../stores/sidebarLayoutStore';
import { usePinnedStore, pinKey, sanitizeNonDmPins, type DockSide, type NonDmPinnedItem } from '../stores/pinnedStore';
import { useAuthStore } from '../stores/authStore';
import { createAuthenticatedApi } from './authApi';
import { decryptSyncJson, encryptSyncJson } from '../utils/serverSyncCrypto';

type GroupedIds = Record<string, string[]>;
export type SyncedSidebarLayout = { collapsed: GroupedIds; categoryPins: GroupedIds };
export type SidebarSyncDocument = SyncedSidebarLayout & {
  taskbarPins: NonDmPinnedItem[];
  dock: { side: DockSide; locked: boolean; rotated: boolean };
};
type RemoteLayout = {
  payload: string | null;
  iv: string | null;
  revision: number;
  legacyLayout?: SyncedSidebarLayout;
};
type RemoteDocument = { doc: SidebarSyncDocument; revision: number; encrypted: boolean; legacy: boolean };
type AuthContext = { userId: string; syncKey: string; generation: number };
type ChangeSet = {
  collapsed: Map<string, boolean>;
  categoryPins: Map<string, boolean>;
  pins: Map<string, NonDmPinnedItem | null>;
  pinOrder: string[] | null;
  dock: Partial<SidebarSyncDocument['dock']>;
};

const SYNC_PATH = '/api/sidebar-layout-sync';
const PUSH_DEBOUNCE_MS = 1000;
const POLL_MS = 60_000;
let initialized = false;
let generation = 0;
let hydratedFor: string | null = null;
let baseDocument: SidebarSyncDocument | null = null;
let applyingRemote = false;
let syncingFor: number | null = null;
let syncAgain = false;
let lastLocalSignature = '';
let retryDelayMs = 5_000;
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

const emptyDocument = (): SidebarSyncDocument => ({
  collapsed: {}, categoryPins: {}, taskbarPins: [],
  dock: { side: 'bottom', locked: false, rotated: false },
});

function authContext(): AuthContext | null {
  const auth = useAuthStore.getState();
  if (!auth.isAuthenticated || auth.user?.accountType !== 'central' || !auth.syncKey || !auth.token) return null;
  return { userId: auth.user.id, syncKey: auth.syncKey, generation };
}

function isCurrent(context: AuthContext): boolean {
  const auth = useAuthStore.getState();
  return generation === context.generation && auth.isAuthenticated && !!auth.token
    && auth.user?.accountType === 'central' && auth.user.id === context.userId
    && auth.syncKey === context.syncKey;
}

function clearTimers() {
  if (pushTimer) clearTimeout(pushTimer);
  if (retryTimer) clearTimeout(retryTimer);
  pushTimer = null;
  retryTimer = null;
}

/** Store keys are realm|id; the encrypted document groups IDs by realm. */
export function toSynced(flat: Record<string, true>): GroupedIds {
  const groups = new Map<string, string[]>();
  for (const key of Object.keys(flat)) {
    const split = key.lastIndexOf('|');
    if (split <= 0 || split === key.length - 1) continue;
    const realm = key.slice(0, split);
    const ids = groups.get(realm) ?? [];
    ids.push(key.slice(split + 1));
    groups.set(realm, ids);
  }
  return Object.fromEntries([...groups].sort(([a], [b]) => a.localeCompare(b))
    .map(([realm, ids]) => [realm, [...new Set(ids)].sort()]));
}

export function fromSynced(grouped: GroupedIds | undefined): Record<string, true> {
  const entries: Array<[string, true]> = [];
  for (const [realm, ids] of Object.entries(grouped ?? {})) {
    if (!Array.isArray(ids)) continue;
    for (const id of ids) if (typeof id === 'string') entries.push([realm + '|' + id, true]);
  }
  return Object.fromEntries(entries);
}

function cleanGrouped(input: unknown): GroupedIds {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const groups = new Map<string, string[]>();
  // eslint-disable-next-line no-control-regex
  const control = /[\u0000-\u001f\u007f]/;
  for (const [realm, rawIds] of Object.entries(input)) {
    if (!realm || realm.length > 300 || control.test(realm) || !Array.isArray(rawIds)) continue;
    const ids = [...new Set(rawIds.filter((id): id is string =>
      typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)))];
    if (ids.length) groups.set(realm, ids.sort());
  }
  return Object.fromEntries([...groups].sort(([a], [b]) => a.localeCompare(b)));
}

function cleanDocument(input: unknown): SidebarSyncDocument | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const data = input as Record<string, unknown>;
  const rawDock = data.dock && typeof data.dock === 'object' && !Array.isArray(data.dock)
    ? data.dock as Record<string, unknown> : {};
  const side = rawDock.side;
  return {
    collapsed: cleanGrouped(data.collapsed),
    categoryPins: cleanGrouped(data.categoryPins),
    taskbarPins: sanitizeNonDmPins(data.taskbarPins),
    dock: {
      side: side === 'top' || side === 'left' || side === 'right' ? side : 'bottom',
      locked: rawDock.locked === true,
      rotated: rawDock.rotated === true,
    },
  };
}

function captureDocument(): SidebarSyncDocument {
  const sidebar = useSidebarLayoutStore.getState();
  const pinned = usePinnedStore.getState();
  return cleanDocument({
    collapsed: toSynced(sidebar.collapsedCategories),
    categoryPins: toSynced(sidebar.categoryPins),
    taskbarPins: pinned.pinnedItems.filter((pin) => pin.type !== 'dm'),
    dock: { side: pinned.dockSide, locked: pinned.locked, rotated: pinned.rotated },
  })!;
}

function signature(doc: SidebarSyncDocument): string { return JSON.stringify(doc); }

function flatten(grouped: GroupedIds): Set<string> {
  return new Set(Object.entries(grouped).flatMap(([realm, ids]) => ids.map((id) => realm + '|' + id)));
}

function flagChanges(before: GroupedIds, after: GroupedIds): Map<string, boolean> {
  const a = flatten(before);
  const b = flatten(after);
  const changes = new Map<string, boolean>();
  for (const key of new Set([...a, ...b])) if (a.has(key) !== b.has(key)) changes.set(key, b.has(key));
  return changes;
}

function changesBetween(before: SidebarSyncDocument, after: SidebarSyncDocument): ChangeSet {
  const oldPins = new Map(before.taskbarPins.map((pin) => [pinKey(pin), pin]));
  const newPins = new Map(after.taskbarPins.map((pin) => [pinKey(pin), pin]));
  const pins = new Map<string, NonDmPinnedItem | null>();
  for (const key of new Set([...oldPins.keys(), ...newPins.keys()])) {
    const oldPin = oldPins.get(key);
    const newPin = newPins.get(key);
    if (JSON.stringify(oldPin) !== JSON.stringify(newPin)) pins.set(key, newPin ?? null);
  }
  const beforeOrder = before.taskbarPins.map(pinKey);
  const afterOrder = after.taskbarPins.map(pinKey);
  const dock: ChangeSet['dock'] = {};
  if (before.dock.side !== after.dock.side) dock.side = after.dock.side;
  if (before.dock.locked !== after.dock.locked) dock.locked = after.dock.locked;
  if (before.dock.rotated !== after.dock.rotated) dock.rotated = after.dock.rotated;
  return {
    collapsed: flagChanges(before.collapsed, after.collapsed),
    categoryPins: flagChanges(before.categoryPins, after.categoryPins),
    pins,
    pinOrder: JSON.stringify(beforeOrder) === JSON.stringify(afterOrder) ? null : afterOrder,
    dock,
  };
}

function applyChanges(remote: SidebarSyncDocument, changes: ChangeSet): SidebarSyncDocument {
  const applyFlags = (grouped: GroupedIds, flags: Map<string, boolean>) => {
    const flat = fromSynced(grouped);
    for (const [key, enabled] of flags) {
      if (enabled) flat[key] = true;
      else delete flat[key];
    }
    return toSynced(flat);
  };
  const pins = new Map(remote.taskbarPins.map((pin) => [pinKey(pin), pin]));
  for (const [key, pin] of changes.pins) {
    if (pin) pins.set(key, pin);
    else pins.delete(key);
  }
  const order = changes.pinOrder ?? remote.taskbarPins.map(pinKey);
  const ordered: NonDmPinnedItem[] = [];
  for (const key of order) {
    const pin = pins.get(key);
    if (pin) { ordered.push(pin); pins.delete(key); }
  }
  ordered.push(...pins.values());
  return {
    collapsed: applyFlags(remote.collapsed, changes.collapsed),
    categoryPins: applyFlags(remote.categoryPins, changes.categoryPins),
    taskbarPins: ordered,
    dock: { ...remote.dock, ...changes.dock },
  };
}

function applyDocument(doc: SidebarSyncDocument, userId: string) {
  applyingRemote = true;
  try {
    usePinnedStore.getState().setNonDmPins(doc.taskbarPins);
    usePinnedStore.getState().setDockPreferences({
      dockSide: doc.dock.side, locked: doc.dock.locked, rotated: doc.dock.rotated,
    });
    useSidebarLayoutStore.getState().replaceLayout({
      collapsedCategories: fromSynced(doc.collapsed),
      categoryPins: fromSynced(doc.categoryPins),
    }, userId);
    lastLocalSignature = signature(captureDocument());
  } finally { applyingRemote = false; }
}

function acceptBaseline(doc: SidebarSyncDocument) {
  baseDocument = doc;
  useSidebarLayoutStore.setState({ syncedSnapshot: signature(doc), initialSnapshot: null });
}

function savedBaseline(userId: string): SidebarSyncDocument | null {
  const store = useSidebarLayoutStore.getState();
  if (store.ownerId !== userId || !store.syncedSnapshot) return null;
  try { return cleanDocument(JSON.parse(store.syncedSnapshot)); } catch { return null; }
}

async function fetchRemote(context: AuthContext): Promise<RemoteDocument> {
  const { data } = await createAuthenticatedApi().get<RemoteLayout>(SYNC_PATH);
  if (!isCurrent(context)) throw new Error('Sidebar sync session changed');
  if (!Number.isSafeInteger(data.revision) || data.revision < 0) throw new Error('Invalid sidebar revision');
  if (data.payload !== null || data.iv !== null) {
    if (typeof data.payload !== 'string' || typeof data.iv !== 'string') throw new Error('Invalid encrypted sidebar layout');
    const decrypted = await decryptSyncJson<unknown>(data.payload, data.iv, context.syncKey);
    const doc = cleanDocument(decrypted);
    if (!doc) throw new Error('Cannot decrypt sidebar layout');
    return { doc, revision: data.revision, encrypted: true, legacy: false };
  }
  if (data.legacyLayout) {
    const local = captureDocument();
    return { doc: cleanDocument({ ...local, ...data.legacyLayout })!, revision: data.revision, encrypted: false, legacy: true };
  }
  return { doc: emptyDocument(), revision: data.revision, encrypted: false, legacy: false };
}

function schedulePush(delayMs = PUSH_DEBOUNCE_MS) {
  if (pushTimer) clearTimeout(pushTimer);
  const scheduledGeneration = generation;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    if (generation === scheduledGeneration) void syncNow();
  }, delayMs);
}

function scheduleRetry() {
  if (retryTimer) clearTimeout(retryTimer);
  const scheduledGeneration = generation;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (generation !== scheduledGeneration) return;
    if (hydratedFor) void syncNow();
    else void hydrateSidebarLayoutFromCentral();
  }, retryDelayMs);
  retryDelayMs = Math.min(retryDelayMs * 2, 60_000);
}

async function syncNow() {
  const context = authContext();
  if (!context || hydratedFor !== context.userId || !baseDocument) return;
  if (syncingFor === context.generation) { syncAgain = true; return; }
  syncingFor = context.generation;
  try {
    for (let attempt = 0; attempt < 3 && isCurrent(context); attempt++) {
      const remote = await fetchRemote(context);
      const localAtStart = captureDocument();
      const desired = applyChanges(remote.doc, changesBetween(baseDocument, localAtStart));
      if (remote.encrypted && signature(desired) === signature(remote.doc)) {
        if (!isCurrent(context)) return;
        const editsDuring = changesBetween(localAtStart, captureDocument());
        applyDocument(applyChanges(remote.doc, editsDuring), context.userId);
        acceptBaseline(remote.doc);
        retryDelayMs = 5_000;
        return;
      }
      const encrypted = await encryptSyncJson(desired, context.syncKey);
      if (!isCurrent(context)) return;
      try {
        await createAuthenticatedApi().put(SYNC_PATH, { ...encrypted, expectedRevision: remote.revision });
      } catch (error) {
        if (axios.isAxiosError(error) && error.response?.status === 409
          && error.response?.data?.code === 'SIDEBAR_LAYOUT_CONFLICT') continue;
        throw error;
      }
      if (!isCurrent(context)) return;
      const editsDuring = changesBetween(localAtStart, captureDocument());
      applyDocument(applyChanges(desired, editsDuring), context.userId);
      acceptBaseline(desired);
      retryDelayMs = 5_000;
      if (signature(captureDocument()) !== signature(desired)) syncAgain = true;
      return;
    }
    if (isCurrent(context)) scheduleRetry();
  } catch {
    if (isCurrent(context)) scheduleRetry();
  } finally {
    if (syncingFor === context.generation) syncingFor = null;
    if (syncAgain) {
      syncAgain = false;
      if (isCurrent(context)) schedulePush();
    }
  }
}

/** Pull account layout, preserving offline edits and edits made while GET runs. */
export async function hydrateSidebarLayoutFromCentral() {
  if (!authContext()) return;
  generation++;
  clearTimers();
  hydratedFor = null;
  baseDocument = null;
  syncAgain = false;
  retryDelayMs = 5_000;
  const context = authContext()!;
  const store = useSidebarLayoutStore.getState();
  const localIsMine = store.ownerId === null || store.ownerId === context.userId;
  const previous = localIsMine ? savedBaseline(context.userId) : null;
  if (!localIsMine) {
    applyingRemote = true;
    try {
      store.clearLayout();
      usePinnedStore.getState().setNonDmPins([]);
      usePinnedStore.getState().setDockPreferences({ dockSide: 'bottom', locked: false, rotated: false });
    } finally { applyingRemote = false; }
  }
  const localAtStart = captureDocument();
  let started = localAtStart;
  if (!previous) {
    const savedInitial = useSidebarLayoutStore.getState().initialSnapshot;
    if (savedInitial) {
      try { started = cleanDocument(JSON.parse(savedInitial)) ?? localAtStart; } catch { started = localAtStart; }
    } else {
      useSidebarLayoutStore.getState().setInitialSnapshot(signature(localAtStart));
    }
  }
  // Claim this device copy before any network wait, so another account cannot
  // adopt edits made while the first pull is offline.
  useSidebarLayoutStore.setState({ ownerId: context.userId });
  try {
    const remote = await fetchRemote(context);
    if (!isCurrent(context)) return;
    const current = captureDocument();
    let desired: SidebarSyncDocument;
    if (previous) {
      desired = applyChanges(remote.doc, changesBetween(previous, current));
    } else if (remote.encrypted) {
      // Central is authoritative on the first upgraded device. Only edits
      // made after its first pull attempt are merged, even across offline retries.
      desired = applyChanges(remote.doc, changesBetween(started, current));
    } else if (remote.legacy) {
      desired = applyChanges(remote.doc, changesBetween(started, current));
    } else {
      desired = current;
    }
    applyDocument(desired, context.userId);
    acceptBaseline(remote.doc);
    hydratedFor = context.userId;
    if (!remote.encrypted || signature(desired) !== signature(remote.doc)) schedulePush(0);
  } catch {
    if (isCurrent(context)) scheduleRetry();
  }
}

/** Watch both stores; refresh on focus and periodically for other-device edits. */
export function initSidebarLayoutSync() {
  if (initialized) return;
  initialized = true;
  const onChange = () => {
    if (applyingRemote) return;
    const sig = signature(captureDocument());
    if (sig === lastLocalSignature) return;
    lastLocalSignature = sig;
    const context = authContext();
    if (context && hydratedFor === context.userId) schedulePush();
  };
  useSidebarLayoutStore.subscribe(onChange);
  usePinnedStore.subscribe(onChange);
  window.addEventListener('focus', () => {
    if (hydratedFor && authContext()) void syncNow();
  });
  window.setInterval(() => {
    if (hydratedFor && authContext()) void syncNow();
  }, POLL_MS);
}
