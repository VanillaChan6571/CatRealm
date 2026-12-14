import { create } from 'zustand';
import { AUTH_BASE } from './authApi';
import { useAuthStore } from '../stores/authStore';
import { clearRadioCache, getCachedRadioUrl, saveRadioTrack } from './radioCache';

// CatRealm Radio is a "live" station: the track position is derived from the
// listener's local wall clock, so everyone hears the same part at the same local
// time. With a 2h track, 03:26 local starts at 01:26:00 (time-of-day mod length).
// Central hosts the files (see Agents-Docs/HANDOFF-Central-CatRealm-Radio.md).

export type RadioScene = 'night' | 'winter';

export type RadioStation = {
  id: string;
  title: string;
  // Path on Central (and on the catrealm.app site, the fallback host).
  path: string;
  // The Now Playing strip's backdrop for this station.
  scene: RadioScene;
};

export const RADIO_STATIONS: readonly RadioStation[] = [
  { id: 'cozy', title: 'Cozy Vibes', path: '/radio/CatRealmCozyVibes.mp3', scene: 'night' },
  { id: 'winter', title: 'Winter Vibes', path: '/radio/CatRealmWinterVibes.mp3', scene: 'winter' },
];
export const DEFAULT_RADIO_STATION_ID = 'cozy';

// The public site serves the same radio folder. It's only a fallback: it has no
// CORS headers, so a track played from it streams but can't be saved offline.
const RADIO_FALLBACK_BASE = 'https://catrealm.app';

export function getRadioStation(id: string | null | undefined): RadioStation {
  return RADIO_STATIONS.find((station) => station.id === id) ?? RADIO_STATIONS[0];
}

/** Where to fetch a station from, in order. VITE_RADIO_TRACK_URL overrides Cozy Vibes (e.g. a CDN). */
export function radioStationUrls(station: RadioStation): string[] {
  const override = station.id === DEFAULT_RADIO_STATION_ID ? import.meta.env.VITE_RADIO_TRACK_URL : undefined;
  const primary = override || `${AUTH_BASE}${station.path}`;
  const fallback = `${RADIO_FALLBACK_BASE}${station.path}`;
  return primary === fallback ? [primary] : [primary, fallback];
}

/** Each station's primary URL: the copies worth keeping saved on this device. */
export const RADIO_STATION_URLS: readonly string[] = RADIO_STATIONS.map((station) => radioStationUrls(station)[0]);

// Fallback until metadata loads; the real duration replaces it.
const RADIO_TRACK_FALLBACK_SECONDS = 7200;
// Re-seek when buffering/sleep drifts us further than this from the clock.
const RADIO_DRIFT_TOLERANCE_SECONDS = 4;
const RADIO_DRIFT_CHECK_MS = 15_000;
const RADIO_VOLUME_KEY = 'catrealm:radio-volume';
const RADIO_NIGHT_SKY_KEY = 'catrealm:radio-night-sky';
const RADIO_STATION_KEY = 'catrealm:radio-station';
const RADIO_SNOW_KEY = 'catrealm:radio-snow';
// Only save the full track for listeners who stay a while.
const RADIO_SAVE_AFTER_MS = 60_000;

export type RadioStatus = 'stopped' | 'loading' | 'playing' | 'error';

export function getRadioOffsetSeconds(now: Date, trackSeconds: number): number {
  const secondsOfDay = now.getHours() * 3600
    + now.getMinutes() * 60
    + now.getSeconds()
    + now.getMilliseconds() / 1000;
  if (!Number.isFinite(trackSeconds) || trackSeconds <= 0) return 0;
  return secondsOfDay % trackSeconds;
}

function readStoredVolume(): number {
  try {
    const raw = localStorage.getItem(RADIO_VOLUME_KEY);
    const parsed = raw == null ? NaN : Number(raw);
    if (Number.isFinite(parsed)) return Math.max(0, Math.min(100, parsed));
  } catch { /* storage unavailable */ }
  return 50;
}

function readStoredNightSky(): boolean {
  try {
    return localStorage.getItem(RADIO_NIGHT_SKY_KEY) !== 'off';
  } catch { /* storage unavailable */ }
  return true;
}

function readStoredSnow(): boolean {
  try {
    return localStorage.getItem(RADIO_SNOW_KEY) === 'on';
  } catch { /* storage unavailable */ }
  return false;
}

function readStoredStation(): string {
  try {
    return getRadioStation(localStorage.getItem(RADIO_STATION_KEY)).id;
  } catch { /* storage unavailable */ }
  return DEFAULT_RADIO_STATION_ID;
}

type RadioState = {
  status: RadioStatus;
  stationId: string;
  volume: number;
  // Show the station's scene (night sky, snowfall) behind Now Playing.
  nightSky: boolean;
  // Snow falling over the whole client while the radio plays.
  snow: boolean;
  // Tune in to `stationId` (default: the current station).
  play: (stationId?: string) => void;
  stop: () => void;
  toggle: () => void;
  setVolume: (volume: number) => void;
  toggleNightSky: () => void;
  toggleSnow: () => void;
};

let audio: HTMLAudioElement | null = null;
let driftTimer: ReturnType<typeof setInterval> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let localUrl: string | null = null;

function trackSeconds(el: HTMLAudioElement): number {
  return Number.isFinite(el.duration) && el.duration > 0 ? el.duration : RADIO_TRACK_FALLBACK_SECONDS;
}

function syncToClock(el: HTMLAudioElement) {
  const target = getRadioOffsetSeconds(new Date(), trackSeconds(el));
  if (Math.abs(el.currentTime - target) > RADIO_DRIFT_TOLERANCE_SECONDS) {
    el.currentTime = target;
  }
}

function teardown() {
  if (driftTimer) {
    clearInterval(driftTimer);
    driftTimer = null;
  }
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (audio) {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    audio = null;
  }
  if (localUrl) {
    URL.revokeObjectURL(localUrl);
    localUrl = null;
  }
}

export const useRadioStore = create<RadioState>((set, get) => {
  // Plays `station` from its `attempt`-th URL; on a load error, tries the next.
  const start = (station: RadioStation, attempt: number) => {
    teardown();
    const urls = radioStationUrls(station);
    const url = urls[attempt];
    const el = new Audio();
    audio = el;
    el.preload = 'metadata';
    el.loop = true;
    el.volume = get().volume / 100;
    set({ status: 'loading' });

    el.addEventListener('loadedmetadata', () => {
      if (audio !== el) return;
      el.currentTime = getRadioOffsetSeconds(new Date(), trackSeconds(el));
      el.play().catch((err) => {
        if (audio !== el) return;
        console.warn('[Radio] play() rejected:', err);
        teardown();
        set({ status: 'error' });
      });
    }, { once: true });
    el.addEventListener('playing', () => {
      if (audio === el) set({ status: 'playing' });
    });
    el.addEventListener('waiting', () => {
      if (audio === el) set({ status: 'loading' });
    });
    el.addEventListener('error', () => {
      if (audio !== el) return;
      console.warn('[Radio] stream error:', station.id, url, el.error?.code, el.error?.message);
      // A bad saved copy shouldn't stick: drop it so the next play streams.
      if (localUrl) void clearRadioCache();
      if (!localUrl && attempt + 1 < urls.length) {
        start(station, attempt + 1);
        return;
      }
      teardown();
      set({ status: 'error' });
    });

    driftTimer = setInterval(() => {
      if (audio === el && !el.paused) syncToClock(el);
    }, RADIO_DRIFT_CHECK_MS);

    const resolveSource = attempt === 0 ? getCachedRadioUrl(url) : Promise.resolve(null);
    void resolveSource.then((cachedUrl) => {
      if (audio !== el) {
        if (cachedUrl) URL.revokeObjectURL(cachedUrl);
        return;
      }
      localUrl = cachedUrl;
      el.src = cachedUrl ?? url;
      // Only the primary (Central) copy can be saved: the fallback has no CORS.
      if (!cachedUrl && attempt === 0) {
        saveTimer = setTimeout(() => {
          saveTimer = null;
          if (audio === el) void saveRadioTrack(url, RADIO_STATION_URLS);
        }, RADIO_SAVE_AFTER_MS);
      }
    });
  };

  return {
    status: 'stopped',
    stationId: readStoredStation(),
    volume: readStoredVolume(),
    nightSky: readStoredNightSky(),
    snow: readStoredSnow(),

    play: (stationId) => {
      if (typeof window === 'undefined') return;
      const station = getRadioStation(stationId ?? get().stationId);
      try { localStorage.setItem(RADIO_STATION_KEY, station.id); } catch { /* storage unavailable */ }
      set({ stationId: station.id });
      start(station, 0);
    },

    stop: () => {
      teardown();
      set({ status: 'stopped' });
    },

    toggle: () => {
      const { status, play, stop } = get();
      if (status === 'playing' || status === 'loading') stop();
      else play();
    },

    setVolume: (volume) => {
      const next = Math.max(0, Math.min(100, Math.round(volume)));
      if (audio) audio.volume = next / 100;
      try { localStorage.setItem(RADIO_VOLUME_KEY, String(next)); } catch { /* storage unavailable */ }
      set({ volume: next });
    },

    toggleNightSky: () => {
      const next = !get().nightSky;
      try { localStorage.setItem(RADIO_NIGHT_SKY_KEY, next ? 'on' : 'off'); } catch { /* storage unavailable */ }
      set({ nightSky: next });
    },

    toggleSnow: () => {
      const next = !get().snow;
      try { localStorage.setItem(RADIO_SNOW_KEY, next ? 'on' : 'off'); } catch { /* storage unavailable */ }
      set({ snow: next });
    },
  };
});

export function getRadioPosition(): { current: number; total: number } | null {
  if (!audio) return null;
  return { current: audio.currentTime, total: trackSeconds(audio) };
}

// Don't keep the station playing behind the login screen.
useAuthStore.subscribe((state, prev) => {
  if (prev.user && !state.user) useRadioStore.getState().stop();
});
