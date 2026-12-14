import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SETTINGS_KEY = 'catrealm.settings';
const TRIO_DEFAULT_MARKER = 'catrealm:trio-profile-default-on';

async function loadSettingsStore() {
  const { useSettingsStore } = await import('../settingsStore');
  return useSettingsStore;
}

describe('Trio profile viewer default', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.resetModules();
  });

  afterEach(() => {
    window.localStorage.clear();
    vi.resetModules();
  });

  it('starts fresh installs with Trio enabled', async () => {
    const settings = await loadSettingsStore();

    expect(settings.getState().catLabProfileTriptych).toBe(true);
    expect(window.localStorage.getItem(TRIO_DEFAULT_MARKER)).toBe('1');
  });

  it('migrates the old default once, then keeps an explicit opt-out after reload', async () => {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify({ catLabProfileTriptych: false }));
    const settings = await loadSettingsStore();

    expect(settings.getState().catLabProfileTriptych).toBe(true);
    expect(window.localStorage.getItem(TRIO_DEFAULT_MARKER)).toBe('1');
    expect(JSON.parse(window.localStorage.getItem(SETTINGS_KEY) || '{}').catLabProfileTriptych).toBe(true);

    settings.getState().setCatLabProfileTriptych(false);
    vi.resetModules();
    const reloadedSettings = await loadSettingsStore();

    expect(reloadedSettings.getState().catLabProfileTriptych).toBe(false);
    expect(JSON.parse(window.localStorage.getItem(SETTINGS_KEY) || '{}').catLabProfileTriptych).toBe(false);
  });
});
