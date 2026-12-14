import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CreateChannelModal } from '../CreateChannelModal';
import { useUIStore } from '../../../stores/uiStore';
import { useChannelStore } from '../../../stores/channelStore';
import { channelNamePreview } from '../../../lib/channelNames';

const createChannel = vi.fn().mockResolvedValue(undefined);

function openWizard(data?: unknown) {
  render(<CreateChannelModal />);
  act(() => { useUIStore.setState({ activeModal: 'createChannel', modalData: data ?? null }); });
}

describe('CreateChannelModal wizard', () => {
  beforeEach(() => {
    createChannel.mockClear();
    useUIStore.setState({ activeModal: null, modalData: null });
    useChannelStore.setState({
      createChannel,
      categories: [{ id: 'cat-1', name: 'Casual Area' }, { id: 'cat-2', name: 'Games' }],
    } as unknown as Partial<ReturnType<typeof useChannelStore.getState>>);
  });
  afterEach(() => cleanup());

  it('walks type, name, category and confirm, then creates the channel', async () => {
    openWizard();
    fireEvent.click(screen.getByRole('radio', { name: /Voice/ }));
    fireEvent.change(screen.getByLabelText('Channel name'), { target: { value: 'Chill Zone' } });
    expect(screen.getByText('chill-zone')).toBeTruthy(); // preview without caps & spaces
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('radio', { name: /Games/ }));
    expect(screen.getByText('Games')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Create channel/ })); });
    expect(createChannel).toHaveBeenCalledWith('Chill Zone', '', 'voice', 'cat-2', false);
  });

  it('skips the category question when opened from a category menu, and keeps caps & spaces when asked', async () => {
    openWizard({ categoryId: 'cat-1' });
    fireEvent.click(screen.getByRole('radio', { name: /Text/ }));
    fireEvent.change(screen.getByLabelText('Channel name'), { target: { value: 'General Cat Chat' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.queryByRole('radiogroup', { name: 'Category' })).toBeNull();
    expect(screen.getByText('Casual Area')).toBeTruthy(); // in the summary
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Create channel/ })); });
    expect(createChannel).toHaveBeenCalledWith('General Cat Chat', '', 'basic', 'cat-1', true);
  });

  it('goes back a step, and needs a name before moving on', () => {
    openWizard();
    fireEvent.click(screen.getByRole('radio', { name: /Forum/ }));
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Back/ }));
    expect(screen.getByRole('radiogroup', { name: 'Channel type' })).toBeTruthy();
  });

  it('previews names the way the realm stores them', () => {
    expect(channelNamePreview('  General Cat Chat ', false)).toBe('general-cat-chat');
    expect(channelNamePreview('General Cat Chat', true)).toBe('General Cat Chat');
  });
});
