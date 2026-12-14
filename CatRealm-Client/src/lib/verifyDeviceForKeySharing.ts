import { createAuthenticatedApi } from './authApi';
import { getLocalDeviceId, type UserDevice } from './deviceIdentity';
import { completeHostedDeviceProof } from './hostedDeviceProof';

export async function verifyCurrentDeviceForKeySharing(): Promise<UserDevice> {
  const deviceId = getLocalDeviceId();
  const api = createAuthenticatedApi();
  // The bound passkey may belong to auth.catrealm.app even when the web app
  // is open on catrealm.app. Prove it on the auth origin on both platforms.
  return completeHostedDeviceProof(api, deviceId);
}
