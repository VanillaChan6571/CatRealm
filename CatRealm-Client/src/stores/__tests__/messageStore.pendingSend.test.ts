import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Ack = (payload: { status?: string; error?: string; messageId?: string }) => void;

const h = vi.hoisted(() => ({
  socket: null as null | { connected: boolean; emit: ReturnType<typeof vi.fn> },
  auth: { user: { id: 'me', accountType: 'local', username: 'me' }, token: null, serverUrl: 'https://realm.example' },
}));

vi.mock('../../lib/socket', () => ({ getSocket: () => h.socket }));
vi.mock('../../lib/api', () => ({ createApi: () => ({ get: vi.fn(), post: vi.fn() }) }));
vi.mock('../../lib/authApi', () => ({ AUTH_BASE: 'https://central.example' }));
vi.mock('../authStore', () => ({ useAuthStore: { getState: () => h.auth } }));

import { findLastOwnEditableMessageId, useMessageStore } from '../messageStore';

const channelMessages = () => useMessageStore.getState().messagesByChannel.c1 ?? [];
const lastAck = (): Ack => h.socket!.emit.mock.calls.at(-1)![2] as Ack;

describe('optimistic channel send', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useMessageStore.getState().reset();
    h.socket = { connected: true, emit: vi.fn() };
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the message as sending until the server answers', () => {
    useMessageStore.getState().sendMessage('c1', 'hello');
    expect(channelMessages()).toHaveLength(1);
    expect(channelMessages()[0].status).toBe('sending');
    expect(h.socket!.emit).toHaveBeenCalledWith('message:send', expect.objectContaining({ content: 'hello' }), expect.any(Function));
  });

  it('marks a timed-out send unconfirmed rather than failed, so no retry can duplicate it', () => {
    useMessageStore.getState().sendMessage('c1', 'hello');
    vi.advanceTimersByTime(15_000);
    expect(channelMessages()[0].status).toBe('unconfirmed');
  });

  it('marks a server rejection failed, where a retry is safe', () => {
    useMessageStore.getState().sendMessage('c1', 'hello');
    lastAck()({ status: 'error', error: 'Slowmode' });
    expect(channelMessages()[0].status).toBe('failed');
    vi.advanceTimersByTime(15_000);
    expect(channelMessages()[0].status).toBe('failed');
  });

  it('settles an acked send with its real id even if the echo is missed', () => {
    useMessageStore.getState().sendMessage('c1', 'hello');
    lastAck()({ status: 'ok', messageId: 'real-1' });
    expect(channelMessages()[0].id).toBe('real-1');
    vi.advanceTimersByTime(5_000);
    expect(channelMessages()[0].status).toBeUndefined();
  });

  it('does not let socket.io buffer a send while disconnected', () => {
    h.socket = { connected: false, emit: vi.fn() };
    useMessageStore.getState().sendMessage('c1', 'hello');
    expect(h.socket.emit).not.toHaveBeenCalled();
    expect(channelMessages()[0].status).toBe('failed');
  });
});

describe('findLastOwnEditableMessageId', () => {
  beforeEach(() => {
    useMessageStore.getState().reset();
  });

  it('skips other users, pending ghosts, system and thread messages', () => {
    const base = { channel_id: 'c1', username: 'x', content: 'hi', edited: 0, created_at: 1 };
    useMessageStore.setState({
      messagesByChannel: {
        c1: [
          { ...base, id: 'mine-old', user_id: 'me' },
          { ...base, id: 'mine-latest', user_id: 'me' },
          { ...base, id: 'theirs', user_id: 'other' },
          { ...base, id: 'thread-reply', user_id: 'me', thread_id: 't1' },
          { ...base, id: 'system', user_id: 'me', message_type: 'system' },
          { ...base, id: 'ghost', user_id: 'me', status: 'sending', client_nonce: 'ghost' },
        ] as never,
      },
    });
    expect(findLastOwnEditableMessageId('c1')).toBe('mine-latest');
    expect(findLastOwnEditableMessageId('empty')).toBeNull();
  });
});
