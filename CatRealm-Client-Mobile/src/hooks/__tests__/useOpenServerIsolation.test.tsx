import { act, renderHook } from '@testing-library/react-native';

const A = 'https://a.invalid';
const B = 'https://b.invalid';
const mockReplace = jest.fn();
const mockGet = jest.fn();
const mockLastChannelByServer: Record<string, string> = {};
let mockGeneration = 0;
const mockServers = [
  { id: A, url: A, token: 'token-A', name: 'A' },
  { id: B, url: B, token: 'token-B', name: 'B' },
];
const mockState = {
  activeServerId: null as string | null,
  realmChannelSyncPending: null as string | null,
  realmChannelSyncFailed: null as string | null,
  channels: {} as Record<string, Array<{ id: string; type: string; position: number }>>,
  byId: (id: string) => mockServers.find((server) => server.id === id),
  setActiveServer: jest.fn(async (id: string) => { mockState.activeServerId = id; }),
  setChannels: jest.fn((id: string, channels: Array<{ id: string; type: string; position: number }>) => { mockState.channels[id] = channels; }),
  setCategories: jest.fn(),
};

jest.mock('expo-router', () => ({ useRouter: () => ({ replace: mockReplace }) }));
jest.mock('@/lib/api', () => ({ createApi: (...args: unknown[]) => ({ get: (path: string) => mockGet(...args, path) }) }));
jest.mock('@/stores/serverStore', () => ({ useServerStore: { getState: () => mockState } }));
jest.mock('@/stores/channelStore', () => ({ useChannelStore: { getState: () => ({ lastChannelByServer: mockLastChannelByServer }) } }));
jest.mock('@/lib/accountSession', () => ({ captureAccountSession: () => {
  const generation = mockGeneration;
  return { isSameSession: () => generation === mockGeneration };
} }));

import { useOpenServer } from '../useOpenServer';

beforeEach(() => {
  jest.clearAllMocks();
  mockGeneration = 0;
  mockState.activeServerId = null;
  mockState.channels = {};
  for (const key of Object.keys(mockLastChannelByServer)) delete mockLastChannelByServer[key];
  mockState.realmChannelSyncPending = null;
  mockState.realmChannelSyncFailed = null;
  mockState.setActiveServer.mockImplementation(async (id: string) => { mockState.activeServerId = id; });
  mockGet.mockImplementation(async (_url: string, _token: string, path: string) => ({
    data: path === '/api/channels' ? [{ id: 'room', type: 'basic', position: 0 }] : [],
  }));
});

test('a delayed channel response from account A cannot update or navigate account B', async () => {
  let releaseChannels!: (value: { data: Array<{ id: string; type: string; position: number }> }) => void;
  mockGet.mockImplementation((_url: string, _token: string, path: string) => path === '/api/channels'
    ? new Promise((resolve) => { releaseChannels = resolve; })
    : Promise.resolve({ data: [] }));
  const { result } = await renderHook(() => useOpenServer());

  let opening!: Promise<void>;
  await act(async () => { opening = result.current(mockServers[0] as never); await Promise.resolve(); });
  expect(mockGet).toHaveBeenCalledWith(A, 'token-A', '/api/channels');
  mockGeneration += 1;
  mockState.activeServerId = B;
  await act(async () => { releaseChannels({ data: [{ id: 'old-room', type: 'basic', position: 0 }] }); await opening; });

  expect(mockState.setChannels).not.toHaveBeenCalled();
  expect(mockReplace).not.toHaveBeenCalled();
  expect(mockGet).toHaveBeenCalledTimes(2);
});

test('an older Realm selection cannot issue requests or navigate after a newer selection', async () => {
  mockLastChannelByServer[B] = 'hidden-room';
  let releaseA!: () => void;
  mockState.setActiveServer.mockImplementation((id: string) => {
    mockState.activeServerId = id;
    return id === A ? new Promise<void>((resolve) => { releaseA = resolve; }) : Promise.resolve();
  });
  const { result } = await renderHook(() => useOpenServer());

  let openingA!: Promise<void>;
  await act(async () => { openingA = result.current(mockServers[0] as never); await Promise.resolve(); });
  await act(async () => { await result.current(mockServers[1] as never); });
  await act(async () => { releaseA(); await openingA; });

  expect(mockGet).not.toHaveBeenCalledWith(A, 'token-A', expect.anything());
  expect(mockState.channels[B]).toEqual([{ id: 'room', type: 'basic', position: 0 }]);
  expect(mockReplace).toHaveBeenCalledTimes(1);
  expect(mockReplace).toHaveBeenCalledWith(expect.objectContaining({ params: { serverId: B, channelId: 'room' } }));
});
