import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChannelPinOptionsModal } from '../ChannelPinOptionsModal';
import { usePinnedStore, type PinnedItem } from '../../../stores/pinnedStore';
import { useSidebarLayoutStore } from '../../../stores/sidebarLayoutStore';

const REALM = 'https://realm.test';
const item: PinnedItem = { type: 'channel', serverUrl: REALM, channelId: 'ch-1', name: 'dnd', channelType: 'basic', serverIcon: null, serverName: 'Realm' };

function ask() {
  act(() => useSidebarLayoutStore.getState().openPinOptions({ serverUrl: REALM, channelId: 'ch-1', channelName: 'dnd', taskbarItem: item }));
}

describe('ChannelPinOptionsModal', () => {
  beforeEach(() => {
    usePinnedStore.setState({ pinnedItems: [] });
    useSidebarLayoutStore.setState({ collapsedCategories: {}, categoryPins: {}, pinOptions: null });
  });
  afterEach(() => cleanup());

  it('pins only to the category when the taskbar toggle stays off', () => {
    render(<ChannelPinOptionsModal />);
    ask();
    expect(screen.getAllByText(/Where should I pin #dnd\?/).length).toBeGreaterThan(0);
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByRole('switch', { name: 'Pin to category' }));
    fireEvent.click(save);
    expect(useSidebarLayoutStore.getState().isCategoryPinned(REALM, 'ch-1')).toBe(true);
    expect(usePinnedStore.getState().pinnedItems).toEqual([]);
    expect(useSidebarLayoutStore.getState().pinOptions).toBeNull();
  });

  it('starts from the current pins and can unpin from the taskbar', () => {
    usePinnedStore.setState({ pinnedItems: [item] });
    useSidebarLayoutStore.setState({ categoryPins: { [`${REALM}|ch-1`]: true } });
    render(<ChannelPinOptionsModal />);
    ask();
    expect((screen.getByRole('switch', { name: 'Pin to taskbar' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('switch', { name: 'Pin to category' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('switch', { name: 'Pin to taskbar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(usePinnedStore.getState().pinnedItems).toEqual([]);
    expect(useSidebarLayoutStore.getState().isCategoryPinned(REALM, 'ch-1')).toBe(true);
  });
});
