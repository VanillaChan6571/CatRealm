import { base64ToBytes, bytesToBase64 } from './base64';
import type { DMKeyManifest } from './dmKeyStore';

export type WrappedKeyEntry = { deviceId: string; wrappedConversationSecret: string };

export type DMV3UpgradeProposal = {
  proposalId: string;
  proposerUserId: string;
  sourceKeyVersion: number;
  targetKeyVersion: number;
  rosterHash: string;
  keyCommitment: string;
  envelopesHash: string;
  proposalMac: string;
  wrappedKeys: WrappedKeyEntry[];
  expiresAt: number;
  status: 'pending' | 'committed' | 'cancelled' | 'expired';
  acceptanceMac?: string | null;
  acceptorUserId?: string | null;
};

const encoder = new TextEncoder();
const hashBase64 = async (bytes: Uint8Array) =>
  bytesToBase64(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource)));

export async function hashDMV3Roster(manifest: DMKeyManifest): Promise<string> {
  const entries = manifest.devices.filter((device) => device.dmTrustState === 'trusted')
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    .map((device) => ({ deviceId: device.id, userId: device.userId,
      dmPublicKey: device.dmPublicKey ?? null, dmPqPublicKey: device.dmPqPublicKey ?? null }));
  return hashBase64(encoder.encode(JSON.stringify(entries)));
}

export async function hashDMV3Envelopes(wrappedKeys: WrappedKeyEntry[]): Promise<string> {
  const entries = [...wrappedKeys].sort((a, b) => a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0)
    .map((entry) => ({ deviceId: entry.deviceId, wrappedConversationSecret: entry.wrappedConversationSecret }));
  return hashBase64(encoder.encode(JSON.stringify(entries)));
}

export async function commitDMV3Secret(secretBase64: string): Promise<string> {
  const secret = base64ToBytes(secretBase64);
  if (secret.length !== 32) throw new Error('Invalid V3 conversation secret');
  return hashBase64(secret);
}

export function dmV3ProposalTranscript(conversationId: string,
  proposal: Pick<DMV3UpgradeProposal, 'proposalId' | 'proposerUserId' | 'sourceKeyVersion' | 'targetKeyVersion' | 'rosterHash' | 'keyCommitment' | 'envelopesHash'>): string {
  return `catrealm:dm-v3-proposal:v1:${conversationId}:${proposal.proposalId}:${proposal.proposerUserId}:${proposal.sourceKeyVersion}:${proposal.targetKeyVersion}:x25519-ml-kem-1024:${proposal.rosterHash}:${proposal.keyCommitment}:${proposal.envelopesHash}`;
}

async function importV2MacKey(v2SecretBase64: string) {
  const key = base64ToBytes(v2SecretBase64);
  if (key.length !== 32) throw new Error('Invalid V2 conversation secret');
  return crypto.subtle.importKey('raw', key as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function signDMV3Mac(v2SecretBase64: string, message: string): Promise<string> {
  const key = await importV2MacKey(v2SecretBase64);
  return bytesToBase64(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message))));
}

export async function verifyDMV3Mac(v2SecretBase64: string, message: string, mac: string): Promise<boolean> {
  try {
    const key = await importV2MacKey(v2SecretBase64);
    const bytes = base64ToBytes(mac);
    return bytes.length === 32 && await crypto.subtle.verify('HMAC', key, bytes as BufferSource, encoder.encode(message));
  } catch { return false; }
}

export function dmV3AcceptanceTranscript(conversationId: string,
  proposal: Parameters<typeof dmV3ProposalTranscript>[1], acceptorUserId: string): string {
  return `catrealm:dm-v3-accept:v1:${dmV3ProposalTranscript(conversationId, proposal)}:${acceptorUserId}`;
}
