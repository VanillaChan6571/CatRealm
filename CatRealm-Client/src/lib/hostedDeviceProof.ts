import type { AxiosInstance } from 'axios';
import type { UserDevice } from './deviceIdentity';
import { AUTH_BASE } from './authApi';

const POLL_INTERVAL_MS = 1000;
const MAX_POLL_ATTEMPTS = 120;

/**
 * Complete a device proof on CatRealm's HTTPS auth origin. Desktop apps run
 * from file://, and the web app may be on a different WebAuthn RP origin from
 * the passkey already bound to this device.
 */
export async function completeHostedDeviceProof(api: AxiosInstance, deviceId: string): Promise<UserDevice> {
  // Open before the first await so browsers treat this as part of the user's
  // Verify click. A popup opened after the API call is commonly blocked.
  const popup = window.electron ? null : window.open('about:blank', '_blank', 'width=520,height=720');
  if (!window.electron && !popup) throw new Error('Allow pop-ups for CatRealm to verify this device with its passkey.');
  if (popup) popup.opener = null;

  try {
    const startRes = await api.post('/api/security/webauthn/desktop/device-protection/start', { deviceId });
    const flowId = String(startRes.data.flowId || '');
    const hostedUrl = new URL(String(startRes.data.url || ''), AUTH_BASE).toString();
    if (!flowId || !startRes.data.url) throw new Error('Device verification could not start.');
    if (new URL(hostedUrl).origin !== new URL(AUTH_BASE).origin) {
      throw new Error('Device verification returned an invalid auth URL.');
    }

    if (popup) {
      if (popup.closed) throw new Error('The device verification window was closed.');
      popup.location.replace(hostedUrl);
    } else {
      if (!window.electron?.openPasskeyWindow) throw new Error('Open the CatRealm passkey window to continue.');
      const openResult = await window.electron.openPasskeyWindow(hostedUrl);
      if (!openResult.ok) throw new Error(openResult.message || 'Open the CatRealm passkey window to continue.');
    }

    for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, POLL_INTERVAL_MS));
      const statusRes = await api.get(
        `/api/security/webauthn/desktop/device-protection/${encodeURIComponent(flowId)}/status`,
      );
      if (statusRes.data.status === 'complete') {
        if (!statusRes.data.device) throw new Error('Device verification completed without device details.');
        return statusRes.data.device as UserDevice;
      }
      if (statusRes.data.status === 'failed') throw new Error(statusRes.data.error || 'Device verification failed.');
    }
    throw new Error('Device verification timed out. Start again if the passkey window is still open.');
  } catch (error) {
    if (popup && !popup.closed) popup.close();
    throw error;
  }
}
