import { beforeEach, describe, expect, it, vi } from 'vitest';

// The real media store starts timers and imports the voice store back on load.
vi.mock('../mediaStore', () => ({ useMediaStore: { getState: () => ({}) }, isMediaCoreActiveForVoice: () => false }));

import { useVoiceStore } from '../voiceStore';

const users = {
  me: { id: 'me' },
  alice: { id: 'alice' },
  bob: { id: 'bob' },
} as unknown as ReturnType<typeof useVoiceStore.getState>['users'];

describe('voice speaking state', () => {
  beforeEach(() => {
    useVoiceStore.setState({ users, speakingByUser: {}, localSpeakingUserId: null });
  });

  it('applies active-speaker lists to everyone when no local analyzer owns a user', () => {
    useVoiceStore.getState().applyActiveSpeakers(new Set(['me', 'alice']));
    expect(useVoiceStore.getState().speakingByUser).toEqual({ me: true, alice: true });
  });

  it('leaves the user owned by the local analyzer alone, so a quiet voice that passed the gate stays lit', () => {
    const store = useVoiceStore.getState();
    store.setLocalSpeakingUserId('me');
    store.setSpeaking('me', true); // the analyzer heard you over your gate
    // LiveKit's server threshold missed you, but Alice started talking.
    store.applyActiveSpeakers(new Set(['alice']));
    expect(useVoiceStore.getState().speakingByUser).toMatchObject({ me: true, alice: true });
    store.applyActiveSpeakers(new Set());
    expect(useVoiceStore.getState().speakingByUser).toMatchObject({ me: true, alice: false });

    // Once the analyzer stops, LiveKit covers you again.
    store.setLocalSpeakingUserId(null);
    store.applyActiveSpeakers(new Set());
    expect(useVoiceStore.getState().speakingByUser.me).toBe(false);
  });

  it("doesn't re-render listeners for an unchanged speaking state", () => {
    useVoiceStore.getState().setSpeaking('alice', true);
    const before = useVoiceStore.getState().speakingByUser;
    useVoiceStore.getState().setSpeaking('alice', true);
    expect(useVoiceStore.getState().speakingByUser).toBe(before);
  });
});
