import { useEffect } from 'react';
import { startAuthentication } from '@simplewebauthn/browser';
import { useAuthStore } from '../stores/authStore';
import { registerCurrentDevice } from '../lib/deviceIdentity';
import { createAuthenticatedApi } from '../lib/authApi';
import { completeHostedDeviceProof } from '../lib/hostedDeviceProof';
import { syncKnownConversationKeys } from '../messaging/crypto/dmKeyStore';
import { ensureDMVaultReady, refreshLegacyDMKeyNotice } from '../lib/dmKeyVault';

const LAUNCH_PROOF_SESSION_PREFIX = 'catrealm.launch-proof.';

export function useDeviceRegistration() {
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);

  useEffect(() => {
    if (!token || user?.accountType !== 'central') return;
    // Show leftover plaintext keys even when device registration fails before
    // the encrypted vault can open. This check never reads or moves key values.
    refreshLegacyDMKeyNotice();
    let stopped = false;
    let running = false;
    let retryTimer: number | null = null;
    let retryDelay = 15_000;
    let proofAttempted = false;
    let registeredDevice: Awaited<ReturnType<typeof registerCurrentDevice>> | null = null;

    function scheduleRetry() {
      if (stopped || retryTimer !== null) return;
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        void initialize();
      }, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 120_000);
    }

    async function proveOnLaunch(device: Awaited<ReturnType<typeof registerCurrentDevice>>) {
      if (
        stopped || !device.proofRequiredOnLaunch
        || device.deviceSecurity === 'software_protected'
        || typeof sessionStorage === 'undefined'
      ) return false;
      const sessionKey = `${LAUNCH_PROOF_SESSION_PREFIX}${device.id}`;
      if (sessionStorage.getItem(sessionKey) === '1' || proofAttempted) return false;
      proofAttempted = true;
      const api = createAuthenticatedApi();
      if (window.electron) {
        await completeHostedDeviceProof(api, device.id);
      } else {
        const optionsRes = await api.post(`/api/devices/${device.id}/proof/options`, {});
        if (stopped) return false;
        const credential = await startAuthentication({ optionsJSON: optionsRes.data });
        if (stopped) return false;
        await api.post(`/api/devices/${device.id}/proof/verify`, { credential });
      }
      if (stopped) return false;
      sessionStorage.setItem(sessionKey, '1');
      await syncKnownConversationKeys();
      return true;
    }

    async function initialize() {
      if (stopped || running) return;
      running = true;
      try {
        const device = registeredDevice ?? await registerCurrentDevice();
        if (stopped) return;
        registeredDevice = device;
        const vault = await ensureDMVaultReady();
        if (stopped) return;
        if (vault) retryDelay = 15_000;
        else scheduleRetry();
        // Hardened devices may need fresh proof before Central will open the
        // vault, so proof must still run when the first open attempt failed.
        void proveOnLaunch(device).then(async (proved) => {
          if (stopped || !proved) return;
          const opened = await ensureDMVaultReady();
          if (opened && retryTimer !== null) {
            window.clearTimeout(retryTimer);
            retryTimer = null;
          }
        }).catch(() => {});
      } catch {
        if (stopped) return;
        // Registration may fail before the vault reports why it could not
        // open. Try the bound-device read and surface its existing warning.
        try { await ensureDMVaultReady(); } catch { /* retry registration below */ }
        scheduleRetry();
      } finally {
        running = false;
      }
    }

    function retryNow() {
      if (retryTimer === null || running) return;
      window.clearTimeout(retryTimer);
      retryTimer = null;
      void initialize();
    }
    function retryWhenVisible() {
      if (document.visibilityState === 'visible') retryNow();
    }
    window.addEventListener('online', retryNow);
    document.addEventListener('visibilitychange', retryWhenVisible);
    void initialize();
    return () => {
      stopped = true;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      window.removeEventListener('online', retryNow);
      document.removeEventListener('visibilitychange', retryWhenVisible);
    };
  }, [token, user?.accountType, user?.id]);
}
