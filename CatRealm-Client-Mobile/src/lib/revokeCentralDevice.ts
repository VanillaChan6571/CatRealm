import { createAuthenticatedApi } from '@/lib/api';
import { captureAccountSession } from '@/lib/accountSession';
import { registerCurrentDevice } from '@/lib/deviceIdentity';

export async function revokeCentralDevice(targetDeviceId: string, totpCode: string, trustedActorDeviceId: string | null): Promise<boolean> {
  const session = captureAccountSession();
  if (session.user?.accountType !== 'central') throw new Error('Sign in to remove a device.');

  if (!trustedActorDeviceId) {
    if (!session.isCurrent()) throw new Error('Account changed.');
    await createAuthenticatedApi().post('/api/security/step-up', { totpCode });
    if (!session.isCurrent()) throw new Error('Account changed.');
  }

  const body = trustedActorDeviceId
    ? { totpCode, actorDeviceId: trustedActorDeviceId }
    : { totpCode };
  const send = async () => {
    if (!session.isCurrent()) throw new Error('Account changed.');
    await createAuthenticatedApi().post(`/api/devices/${encodeURIComponent(targetDeviceId)}/revoke`, body);
    if (!session.isCurrent()) throw new Error('Account changed.');
  };

  try {
    await send();
  } catch (error) {
    if (!session.isCurrent()) throw new Error('Account changed.');
    const proofRequired = (error as { response?: { data?: { proofRequired?: boolean } } })?.response?.data?.proofRequired;
    if (proofRequired) throw new Error('Central must be updated before this device can be removed with 2FA.');
    throw error;
  }

  if (!session.isCurrent()) throw new Error('Account changed.');
  if (trustedActorDeviceId) return true;
  try {
    await registerCurrentDevice({ force: true });
    if (!session.isCurrent()) throw new Error('Account changed.');
    return true;
  } catch {
    if (!session.isCurrent()) throw new Error('Account changed.');
    return false;
  }
}
