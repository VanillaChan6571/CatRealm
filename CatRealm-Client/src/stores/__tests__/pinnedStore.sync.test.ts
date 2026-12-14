import { beforeEach, describe, expect, it } from 'vitest';
import { sanitizeNonDmPins, usePinnedStore, type NonDmPinnedItem, type PinnedItem } from '../pinnedStore';

const channel = (id: string): NonDmPinnedItem => ({
  type: 'channel',
  serverUrl: 'https://realm.test',
  channelId: id,
  name: `Channel ${id}`,
  channelType: 'basic',
  serverIcon: null,
  serverName: 'Realm',
});
const group = (id: string): NonDmPinnedItem => ({
  type: 'group', groupId: id, name: `Group ${id}`, avatar: null,
});
const dm = (id: string): PinnedItem => ({
  type: 'dm', otherUserId: id, username: `Friend ${id}`, avatar: null,
});

describe('pinned store Central reconciliation', () => {
  beforeEach(() => {
    usePinnedStore.setState({
      pinnedItems: [], dockSide: 'bottom', locked: false, rotated: false, pendingConfirm: null,
    });
  });

  it('replaces channel and group pins in Central order while keeping DM pins', () => {
    usePinnedStore.setState({ pinnedItems: [dm('a'), channel('old'), dm('b'), group('old')] });
    usePinnedStore.getState().setNonDmPins([group('new'), channel('new'), channel('extra')]);

    expect(usePinnedStore.getState().pinnedItems).toEqual([
      dm('a'), group('new'), dm('b'), channel('new'), channel('extra'),
    ]);
  });

  it('honors an authoritative empty Central list without deleting DM pins', () => {
    usePinnedStore.setState({ pinnedItems: [channel('old'), dm('a'), group('old')] });
    usePinnedStore.getState().setNonDmPins([]);
    expect(usePinnedStore.getState().pinnedItems).toEqual([dm('a')]);
  });

  it('discards malformed and duplicate Central pins', () => {
    expect(sanitizeNonDmPins([
      channel('one'), channel('one'), group('g1'), group('g1'),
      dm('friend'), { type: 'channel', channelId: 'missing-realm', name: 'Bad', channelType: 'basic' },
      { type: 'channel', serverUrl: 'https://realm.test', channelId: 'bad-type', name: 'Bad', channelType: 'wat' },
      { type: 'group', groupId: '', name: 'Bad' },
    ])).toEqual([channel('one'), group('g1')]);
  });

  it('applies Central dock preferences without changing pins', () => {
    usePinnedStore.setState({ pinnedItems: [dm('a'), channel('one')] });
    usePinnedStore.getState().setDockPreferences({ dockSide: 'left', locked: true, rotated: true });
    expect(usePinnedStore.getState()).toMatchObject({
      pinnedItems: [dm('a'), channel('one')], dockSide: 'left', locked: true, rotated: true,
    });
  });
});
