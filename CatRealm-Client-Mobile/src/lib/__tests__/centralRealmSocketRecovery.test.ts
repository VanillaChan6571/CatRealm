import { attachCentralRealmSocketRecovery } from '../centralRealmSocketRecovery';

function socketFixture() {
  const listeners = new Map<string, Set<(value: unknown) => void>>();
  const socket = {
    on: (event: string, listener: (value: unknown) => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)?.add(listener);
      return socket;
    },
    off: (event: string, listener: (value: unknown) => void) => {
      listeners.get(event)?.delete(listener);
      return socket;
    },
  };
  return {
    socket: socket as unknown as Parameters<typeof attachCentralRealmSocketRecovery>[0],
    emit: (event: string, value: unknown) => listeners.get(event)?.forEach((listener) => listener(value)),
    listenerCount: (event: string) => listeners.get(event)?.size ?? 0,
  };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test('server-forced expiry re-exchanges a Realm credential and retries a Central outage', async () => {
  const fixture = socketFixture();
  const refresh = jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce('fresh-realm-token');
  const dispose = attachCentralRealmSocketRecovery(fixture.socket, refresh);

  fixture.emit('disconnect', 'io server disconnect');
  await Promise.resolve();
  expect(refresh).toHaveBeenCalledTimes(1);
  fixture.emit('connect_error', new Error('Invalid token'));
  expect(refresh).toHaveBeenCalledTimes(1);

  jest.advanceTimersByTime(30_000);
  await Promise.resolve();
  expect(refresh).toHaveBeenCalledTimes(2);
  dispose();
});

test('membership errors do not re-exchange and cleanup stops recovery', async () => {
  const fixture = socketFixture();
  const refresh = jest.fn().mockResolvedValue(null);
  const dispose = attachCentralRealmSocketRecovery(fixture.socket, refresh);

  fixture.emit('connect_error', new Error('Removed from server'));
  expect(refresh).not.toHaveBeenCalled();
  fixture.emit('connect_error', new Error('Invalid token'));
  await Promise.resolve();
  expect(refresh).toHaveBeenCalledTimes(1);
  dispose();
  expect(fixture.listenerCount('disconnect')).toBe(0);
  expect(fixture.listenerCount('connect_error')).toBe(0);
  jest.advanceTimersByTime(30_000);
  expect(refresh).toHaveBeenCalledTimes(1);
});
