import { describe, expect, it, vi } from 'vitest';
import { reloadActiveDMOnKeyUpdate } from '../dmKeyUpdateRefresh';

describe('DM key update refresh', () => {
  it('refreshes the encryption state even if the message reload rejects', async () => {
    const markKeysUpdated = vi.fn();
    const loadMessages = vi.fn().mockRejectedValue(new Error('message load failed'));

    await expect(reloadActiveDMOnKeyUpdate(
      'conversation', () => 'conversation', loadMessages, markKeysUpdated,
    )).rejects.toThrow('message load failed');

    expect(markKeysUpdated).toHaveBeenCalledTimes(2);
    expect(markKeysUpdated).toHaveBeenNthCalledWith(1, 'conversation');
    expect(markKeysUpdated).toHaveBeenNthCalledWith(2, 'conversation');
  });

  it('reloads after an in-flight load and then refreshes the encryption state', async () => {
    let releaseFirstLoad!: () => void;
    const firstLoad = new Promise<void>((resolve) => { releaseFirstLoad = resolve; });
    const loadMessages = vi.fn().mockReturnValueOnce(firstLoad).mockResolvedValue(undefined);
    const markKeysUpdated = vi.fn();
    const refresh = reloadActiveDMOnKeyUpdate(
      'conversation', () => 'conversation', loadMessages, markKeysUpdated,
    );

    expect(loadMessages).toHaveBeenCalledTimes(1);
    expect(markKeysUpdated).toHaveBeenCalledOnce();
    releaseFirstLoad();
    await refresh;
    expect(loadMessages).toHaveBeenCalledTimes(2);
    expect(markKeysUpdated).toHaveBeenCalledTimes(2);
  });
});
