import { AES } from '@stablelib/aes';
import { GCM } from '@stablelib/gcm';
import { hmac } from '@stablelib/hmac';
import { SHA256 } from '@stablelib/sha256';
import { x25519 } from '@noble/curves/ed25519.js';
import { getRandomBytes, randomUUID } from 'expo-crypto';
import { createAuthenticatedApi } from '@/lib/api';
import { getLocalDeviceId, getLocalDmPrivateKey, getLocalDmPqSeed, registerCurrentDevice } from '@/lib/deviceIdentity';
import { useAuthStore } from '@/stores/authStore';
import { getConversationSecret, saveConversationSecret } from '@/lib/dmSecretStorage';
import { accountDeviceIdKey, secureStorage } from '@/lib/storage';
import { utf8ToBytes } from '@/utils/dmCrypto';
import { captureAccountSession } from '@/lib/accountSession';
import { useDMKeyReverificationStore } from '@/stores/dmKeyReverificationStore';
import { canInitiateDMV3 } from '@/lib/dmV3Initiation';
import {
  v3AcceptanceMac, v3BytesToBase64, v3EnvelopesHash,
  v3KeyCommitment, v3MacEquals, v3ProposalMac, v3RosterHash, unwrapV3ConversationSecret,
  wrapV3ConversationSecret, type DMV3ProposalTranscript, type DMV3WrappedKey,
} from '@/lib/dmV3Crypto';

const RECENT_DEVICE_TRUST_MS = 24 * 60 * 60 * 1000;

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP: Record<string, number> = Object.fromEntries(BASE64_ALPHABET.split('').map((c, i) => [c, i]));
function bytesToBase64(bytes: Uint8Array): string { let out=''; let i=0; for(;i+2<bytes.length;i+=3){const c=(bytes[i]<<16)|(bytes[i+1]<<8)|bytes[i+2]; out+=BASE64_ALPHABET[(c>>18)&63]+BASE64_ALPHABET[(c>>12)&63]+BASE64_ALPHABET[(c>>6)&63]+BASE64_ALPHABET[c&63];} if(i<bytes.length){const r=bytes.length-i; const c=(bytes[i]<<16)|(r===2?bytes[i+1]<<8:0); out+=BASE64_ALPHABET[(c>>18)&63]+BASE64_ALPHABET[(c>>12)&63]+(r===2?BASE64_ALPHABET[(c>>6)&63]:'=')+'=';} return out; }
function base64ToBytes(value:string){const clean=value.replace(/\s+/g,''); const pad=clean.endsWith('==')?2:clean.endsWith('=')?1:0; const out=new Uint8Array((clean.length/4)*3-pad); let o=0; for(let i=0;i<clean.length;i+=4){const c=(BASE64_LOOKUP[clean[i]]<<18)|(BASE64_LOOKUP[clean[i+1]]<<12)|((clean[i+2]==='='?0:BASE64_LOOKUP[clean[i+2]])<<6)|(clean[i+3]==='='?0:BASE64_LOOKUP[clean[i+3]]); if(o<out.length)out[o++]=(c>>16)&255;if(o<out.length)out[o++]=(c>>8)&255;if(o<out.length)out[o++]=c&255;} return out;}
const utf8 = utf8ToBytes;
function concat(...parts:Uint8Array[]){const out=new Uint8Array(parts.reduce((s,p)=>s+p.length,0));let o=0;for(const p of parts){out.set(p,o);o+=p.length;}return out;}
function deriveWrapKey(shared:Uint8Array, conversationId:string, keyVersion:number){const prk=hmac(SHA256, utf8(conversationId), shared); return hmac(SHA256, prk, concat(utf8(`catrealm:dm-wrap:v1:${keyVersion}`), new Uint8Array([1])));}
export type DMKeyManifest={conversationId:string;participantUserIds?:string[];activeKeyVersion:number|null;activeSuite?:'v2'|'v3'|null;activeProposalId?:string|null;upgradedAt:number|null;messageCount:number;attachmentEncryptionV1Enabled?:boolean;devices:Array<{id:string;userId:string;dmPublicKey:string|null;dmPqPublicKey?:string|null;notificationPublicKey:string|null;pushCapable:boolean;dmAttachmentE2eeV1?:boolean;dmTrustState:string;trustedAt?:number|null;trustedByDeviceId?:string|null;keyShareBlocked?:boolean;hasWrappedKeyVersions:number[]}>};
export type DMKeyRecoveryRequest={id:string;conversationId:string;keyVersion:number;requesterUserId:string;requesterDeviceId:string;approverUserId:string;status:'pending'|'reviewing'|'approved'|'completed'|'denied'|'cancelled';mode?:'key-copy'|'survivor-trust';survivorProofReady?:boolean;requestedAt:number;reviewUntil:number|null;expiresAt:number};
export function canRequestPeerKeyRecovery(manifest:DMKeyManifest,userId:string,deviceId:string,keyVersion=manifest.activeKeyVersion):boolean{
  if(keyVersion==null)return false;
  const suite=keyVersion===manifest.activeKeyVersion?manifest.activeSuite:'v2';
  return manifest.devices.some(d=>d.id===deviceId&&d.userId===userId&&d.dmTrustState==='trusted'
    &&Boolean(d.dmPublicKey)&&(suite!=='v3'||Boolean(d.dmPqPublicKey))
    &&!d.hasWrappedKeyVersions.includes(keyVersion))
    &&manifest.devices.some(d=>d.userId!==userId&&d.dmTrustState==='trusted'&&d.hasWrappedKeyVersions.includes(keyVersion));
}
// True when every device holding the active key is a hardened device whose
// passkey proof has lapsed — the conversation can't unlock until one of them
// is re-trusted (or re-proves), no matter how long we wait.
export function areAllKeyHoldersBlocked(manifest:DMKeyManifest):boolean{if(manifest.activeKeyVersion==null)return false; const holders=manifest.devices.filter((d)=>d.hasWrappedKeyVersions.includes(manifest.activeKeyVersion!)); return holders.length>0&&holders.every((d)=>d.keyShareBlocked===true);}
// Encryption state of a conversation from THIS device's point of view:
// - 'pending': no active v2 key yet (e.g. the other participant has
//   not set up a key-bearing device, so v2 can't activate).
// - 'synced': the active key has a wrapped copy for this trusted device.
// - 'locked': this device is untrusted or has no active key copy (needs approval /
//   a backfill from another trusted device).
export type DMEncryptionState='pending'|'synced'|'locked';
export function deriveDMEncryptionState(manifest:DMKeyManifest,deviceId:string):DMEncryptionState{if(manifest.activeKeyVersion==null)return 'pending'; const device=manifest.devices.find((entry)=>entry.id===deviceId); if(device?.dmTrustState==='trusted'&&device.hasWrappedKeyVersions.includes(manifest.activeKeyVersion))return 'synced'; return 'locked';}
async function save(conversationId:string,keyVersion:number,secret:string,userId:string,deviceId:string){if(useAuthStore.getState().user?.id!==userId)throw new Error('Account changed'); await saveConversationSecret(userId,deviceId,conversationId,keyVersion,secret);}
export async function getLocalConversationSecret(conversationId:string,keyVersion:number){const userId=useAuthStore.getState().user?.id; if(!userId)return null; const deviceId=await secureStorage.get(accountDeviceIdKey(userId))??await getLocalDeviceId(); const secret=await getConversationSecret(userId,deviceId,conversationId,keyVersion); return useAuthStore.getState().user?.id===userId?secret:null;}
export async function createSurvivorTrustProof(request:DMKeyRecoveryRequest):Promise<string>{
  const userId=useAuthStore.getState().user?.id;
  if(!userId||![request.requesterUserId,request.approverUserId].includes(userId))throw new Error('Account changed during device verification.');
  const secret=await getLocalConversationSecret(request.conversationId,request.keyVersion)
    ??(userId===request.approverUserId?await loadConversationSecretForCurrentDevice(request.conversationId,request.keyVersion):null);
  if(!secret)throw new Error('This device cannot read the DM key needed to verify the other device.');
  const key=base64ToBytes(secret);
  if(key.length!==32)throw new Error('This device has an invalid local DM key.');
  const message=utf8(`catrealm:dm-survivor-trust:v1:${request.id}:${request.conversationId}:${request.keyVersion}:${request.requesterUserId}:${request.requesterDeviceId}`);
  return bytesToBase64(hmac(SHA256,key,message));
}
async function wrapV2Secret(secret:string,pub:string,conversationId:string,keyVersion:number){const eph=getRandomBytes(32); const epk=x25519.getPublicKey(eph); const shared=x25519.getSharedSecret(eph,base64ToBytes(pub)); const cipher=new AES(deriveWrapKey(shared,conversationId,keyVersion)); const gcm=new GCM(cipher); const iv=getRandomBytes(12); const sealed=gcm.seal(iv,base64ToBytes(secret)); gcm.clean(); cipher.clean(); return JSON.stringify({v:1,epk:bytesToBase64(epk),iv:bytesToBase64(iv),ciphertext:bytesToBase64(sealed)});}
async function wrapSecretForDevice(secret:string,device:DMKeyManifest['devices'][number],conversationId:string,keyVersion:number,suite:'v2'|'v3'){
  if(!device.dmPublicKey)throw new Error('Recipient device has no DM key');
  if(suite==='v3'){
    if(!device.dmPqPublicKey)throw new Error('Recipient device must update for V3 DMs');
    return wrapV3ConversationSecret(secret,device.dmPublicKey,device.dmPqPublicKey,conversationId,keyVersion,device.id);
  }
  return wrapV2Secret(secret,device.dmPublicKey,conversationId,keyVersion);
}
async function wrapSecretsForDevices(secret:string,devices:DMKeyManifest['devices'],conversationId:string,keyVersion:number,suite:'v2'|'v3'){
  const wrapped:DMV3WrappedKey[]=[];
  for(const device of devices){
    // ML-KEM-1024 encapsulation is synchronous; let React Native paint between
    // recipients instead of doing the whole trusted-device roster in one task.
    if(suite==='v3')await new Promise<void>(resolve=>setTimeout(resolve,0));
    wrapped.push({deviceId:device.id,wrappedConversationSecret:await wrapSecretForDevice(secret,device,conversationId,keyVersion,suite)});
  }
  return wrapped;
}
async function unwrapSecret(wrapped:string,conversationId:string,keyVersion:number,deviceId:string){
  const p=JSON.parse(wrapped) as {v:number;epk:string;iv:string;ciphertext:string};
  if(p.v===3)return unwrapV3ConversationSecret(wrapped,conversationId,keyVersion,deviceId,await getLocalDmPrivateKey(),await getLocalDmPqSeed());
  if(p.v!==1)throw new Error('Unsupported DM key envelope');
  const shared=x25519.getSharedSecret(await getLocalDmPrivateKey(),base64ToBytes(p.epk));
  const cipher=new AES(deriveWrapKey(shared,conversationId,keyVersion));
  const gcm=new GCM(cipher);
  try{
    const opened=gcm.open(base64ToBytes(p.iv),base64ToBytes(p.ciphertext));
    if(!opened)throw new Error('Failed to unwrap DM key');
    return bytesToBase64(opened);
  }finally{gcm.clean();cipher.clean();shared.fill(0);}
}

function v3EpochPinKey(userId:string,conversationId:string){return `catrealm.dm-highest-epoch.${userId}.${conversationId}`;}
async function pinAndCheckEpoch(manifest:DMKeyManifest){
  const userId=useAuthStore.getState().user?.id;
  if(!userId)return;
  const key=v3EpochPinKey(userId,manifest.conversationId);
  const raw=await secureStorage.get(key);
  const previous=raw?JSON.parse(raw) as {keyVersion:number;suite:'v2'|'v3'}:null;
  const currentVersion=manifest.activeKeyVersion??0;
  const currentSuite=manifest.activeKeyVersion==null?null:(manifest.activeSuite??'v2');
  if(currentSuite==='v3'&&currentVersion>1&&!manifest.activeProposalId){
    throw new Error('DM V3 upgrade is missing both participants\' committed proposal.');
  }
  if(previous&&(currentVersion<previous.keyVersion
    ||(currentVersion===previous.keyVersion&&currentSuite!==previous.suite)
    ||(previous.suite==='v3'&&currentSuite!=='v3')
    ||(previous.suite==='v2'&&currentSuite==='v3'&&!manifest.activeProposalId))){
    throw new Error('DM encryption was rolled back. Do not send until this conversation is recovered.');
  }
  if(currentSuite&&(!previous||currentVersion>previous.keyVersion||currentSuite!==previous.suite)){
    await secureStorage.set(key,JSON.stringify({keyVersion:currentVersion,suite:currentSuite}));
  }
}
export async function fetchDMKeyManifest(conversationId:string){
  const session=captureAccountSession();
  const manifest=(await createAuthenticatedApi().get<DMKeyManifest>(`/api/dms/conversations/${conversationId}/key-manifest`)).data;
  if(!session.isCurrent())throw new Error('Account changed during DM key retrieval.');
  await pinAndCheckEpoch(manifest);
  if(!session.isCurrent())throw new Error('Account changed during DM key retrieval.');
  return manifest;
}

export type DMV3UpgradeProposal = Omit<DMV3ProposalTranscript,'conversationId'> & {
  status: string;
  wrappedKeys: DMV3WrappedKey[];
  proposalMac: string;
  acceptorUserId?: string|null;
  acceptanceMac?: string|null;
  expiresAt: number;
};

export async function fetchV3UpgradeProposal(conversationId:string):Promise<DMV3UpgradeProposal|null>{
  const response=await createAuthenticatedApi().get<{proposal:DMV3UpgradeProposal|null}>(`/api/dms/conversations/${conversationId}/v3-upgrade`);
  return response.data.proposal;
}

function proposalTranscript(conversationId:string,proposal:DMV3UpgradeProposal):DMV3ProposalTranscript{
  return {conversationId,proposalId:proposal.proposalId,proposerUserId:proposal.proposerUserId,
    sourceKeyVersion:proposal.sourceKeyVersion,targetKeyVersion:proposal.targetKeyVersion,
    rosterHash:proposal.rosterHash,keyCommitment:proposal.keyCommitment,envelopesHash:proposal.envelopesHash};
}

async function verifyV3Proposal(conversationId:string,manifest:DMKeyManifest,proposal:DMV3UpgradeProposal,v2Secret:string,checkCurrentRoster:boolean){
  const participants=manifest.participantUserIds??[...new Set(manifest.devices.map(device=>device.userId))];
  if(participants.length!==2||!participants.includes(proposal.proposerUserId))throw new Error('Invalid DM V3 proposer identity.');
  if(manifest.activeKeyVersion!==proposal.sourceKeyVersion&&checkCurrentRoster)throw new Error('The DM key changed before the V3 upgrade.');
  if(proposal.targetKeyVersion!==proposal.sourceKeyVersion+1)throw new Error('Invalid DM V3 key version.');
  if(checkCurrentRoster){
    if(v3RosterHash(manifest.devices)!==proposal.rosterHash)throw new Error('Trusted devices changed during the V3 upgrade.');
    const trusted=manifest.devices.filter(device=>device.dmTrustState==='trusted'&&device.dmPublicKey&&device.dmPqPublicKey);
    const covered=new Set(proposal.wrappedKeys.map(entry=>entry.deviceId));
    if(covered.size!==trusted.length||proposal.wrappedKeys.length!==trusted.length||
      trusted.some(device=>!covered.has(device.id)))throw new Error('DM V3 proposal does not cover every V3-ready device.');
  }
  if(v3EnvelopesHash(proposal.wrappedKeys)!==proposal.envelopesHash)throw new Error('DM V3 upgrade envelopes changed.');
  if(!v3MacEquals(v3ProposalMac(v2Secret,proposalTranscript(conversationId,proposal)),proposal.proposalMac)){
    throw new Error('DM V3 upgrade could not be authenticated with the existing DM key.');
  }
}

export async function proposeV3Upgrade(conversationId:string):Promise<DMV3UpgradeProposal>{
  if(!canInitiateDMV3())throw new Error('This build cannot start a V3 DM upgrade. Update CatRealm to a V3-capable build.');
  const session=captureAccountSession();
  const userId=session.user?.id;
  if(!userId)throw new Error('Sign in before upgrading this DM.');
  const sourceDeviceId=await registerCurrentDevice();
  const manifest=await fetchDMKeyManifest(conversationId);
  if(!session.isCurrent())throw new Error('Account changed during DM upgrade.');
  if(manifest.activeSuite!=='v2'||manifest.activeKeyVersion==null)throw new Error('This DM is not using V2.');
  const trusted=manifest.devices.filter(device=>device.dmTrustState==='trusted'&&device.dmPublicKey&&device.dmPqPublicKey);
  if(!trusted.length)throw new Error('Both participants need a trusted V3-ready device.');
  if(trusted.length>32)throw new Error('This DM has too many trusted devices for V3.');
  const participantIds=manifest.participantUserIds??[...new Set(trusted.map(device=>device.userId))];
  if(!participantIds.every(id=>trusted.some(device=>device.userId===id)))throw new Error('Both participants need a trusted V3 device.');
  const v2Secret=await loadConversationSecretForCurrentDevice(conversationId,manifest.activeKeyVersion,true,'v2');
  if(!v2Secret||!session.isCurrent())throw new Error('This device needs the current V2 DM key before upgrading.');
  const v3Secret=v3BytesToBase64(getRandomBytes(32));
  const targetKeyVersion=manifest.activeKeyVersion+1;
  const wrappedKeys=await wrapSecretsForDevices(v3Secret,trusted,conversationId,targetKeyVersion,'v3');
  const proposalId=randomUUID().toLowerCase();
  const transcript:DMV3ProposalTranscript={conversationId,proposalId,proposerUserId:userId,
    sourceKeyVersion:manifest.activeKeyVersion,targetKeyVersion,rosterHash:v3RosterHash(manifest.devices),
    keyCommitment:v3KeyCommitment(v3Secret),envelopesHash:v3EnvelopesHash(wrappedKeys)};
  if(!session.isCurrent())throw new Error('Account changed during DM upgrade.');
  await createAuthenticatedApi().post(`/api/dms/conversations/${conversationId}/v3-upgrade`,{
    ...transcript,sourceDeviceId,proposalMac:v3ProposalMac(v2Secret,transcript),wrappedKeys,
  });
  if(!session.isCurrent())throw new Error('Account changed during DM upgrade.');
  const proposal=await fetchV3UpgradeProposal(conversationId);
  if(!proposal||proposal.proposalId!==proposalId)throw new Error('DM V3 proposal could not be confirmed.');
  return proposal;
}

export async function acceptV3Upgrade(conversationId:string,proposalId:string):Promise<void>{
  if(!canInitiateDMV3())throw new Error('This build cannot accept a V3 DM upgrade. Update CatRealm to a V3-capable build.');
  const session=captureAccountSession();
  const userId=session.user?.id;
  if(!userId)throw new Error('Sign in before accepting this DM upgrade.');
  const sourceDeviceId=await registerCurrentDevice();
  const [manifest,proposal]=await Promise.all([fetchDMKeyManifest(conversationId),fetchV3UpgradeProposal(conversationId)]);
  if(!session.isCurrent())throw new Error('Account changed during DM upgrade.');
  if(!proposal||proposal.proposalId!==proposalId||proposal.status!=='pending')throw new Error('This DM V3 upgrade is no longer pending.');
  if(proposal.expiresAt*1000<=Date.now())throw new Error('This DM V3 upgrade expired.');
  if(proposal.proposerUserId===userId)throw new Error('The other participant must accept this DM upgrade.');
  if(!manifest.participantUserIds?.includes(userId))throw new Error('This account is not a DM participant.');
  if(manifest.activeSuite!=='v2'||manifest.activeKeyVersion!==proposal.sourceKeyVersion)throw new Error('The DM key changed before acceptance.');
  const v2Secret=await loadConversationSecretForCurrentDevice(conversationId,proposal.sourceKeyVersion,true,'v2');
  if(!v2Secret)throw new Error('This device needs the V2 DM key before accepting.');
  await verifyV3Proposal(conversationId,manifest,proposal,v2Secret,true);
  const ownEnvelope=proposal.wrappedKeys.find(entry=>entry.deviceId===sourceDeviceId);
  if(!ownEnvelope)throw new Error('This device was not included in the DM V3 proposal.');
  const v3Secret=unwrapV3ConversationSecret(ownEnvelope.wrappedConversationSecret,conversationId,proposal.targetKeyVersion,
    sourceDeviceId,await getLocalDmPrivateKey(),await getLocalDmPqSeed());
  if(v3KeyCommitment(v3Secret)!==proposal.keyCommitment)throw new Error('DM V3 upgrade key commitment does not match.');
  if(!session.isCurrent())throw new Error('Account changed during DM upgrade.');
  await createAuthenticatedApi().post(`/api/dms/conversations/${conversationId}/v3-upgrade/${proposalId}/accept`,{
    sourceDeviceId,acceptanceMac:v3AcceptanceMac(v2Secret,proposalTranscript(conversationId,proposal),userId),
  });
  if(!session.isCurrent())throw new Error('Account changed during DM upgrade.');
  const committed=await fetchDMKeyManifest(conversationId);
  if(committed.activeSuite!=='v3'||committed.activeKeyVersion!==proposal.targetKeyVersion||committed.activeProposalId!==proposalId){
    throw new Error('DM V3 upgrade was not committed.');
  }
  await save(conversationId,proposal.targetKeyVersion,v3Secret,userId,sourceDeviceId);
  await verifyCommittedV3Upgrade(conversationId,committed,v3Secret);
}

export async function cancelV3Upgrade(conversationId:string,proposalId:string):Promise<void>{
  await createAuthenticatedApi().post(`/api/dms/conversations/${conversationId}/v3-upgrade/${proposalId}/cancel`,{
    sourceDeviceId:await getLocalDeviceId(),
  });
}

const verifiedCommittedProposals=new Set<string>();
async function verifyCommittedV3Upgrade(conversationId:string,manifest:DMKeyManifest,v3Secret:string):Promise<void>{
  const proposalId=manifest.activeProposalId;
  if(!proposalId)return;
  const cacheKey=`${useAuthStore.getState().user?.id}:${await getLocalDeviceId()}:${conversationId}:${proposalId}`;
  if(verifiedCommittedProposals.has(cacheKey))return;
  const proposal=await fetchV3UpgradeProposal(conversationId);
  if(!proposal||proposal.proposalId!==proposalId||proposal.status!=='committed'||
    proposal.targetKeyVersion!==manifest.activeKeyVersion||!proposal.acceptorUserId||!proposal.acceptanceMac){
    throw new Error('DM V3 upgrade transcript is incomplete.');
  }
  if(proposal.sourceKeyVersion+1!==proposal.targetKeyVersion)throw new Error('Invalid committed DM V3 key version.');
  const participants=manifest.participantUserIds??[...new Set(manifest.devices.map(device=>device.userId))];
  if(participants.length!==2||!participants.includes(proposal.proposerUserId)||
    proposal.acceptorUserId===proposal.proposerUserId||!participants.includes(proposal.acceptorUserId)){
    throw new Error('DM V3 acceptance identity does not match this conversation.');
  }
  if(v3EnvelopesHash(proposal.wrappedKeys)!==proposal.envelopesHash||v3KeyCommitment(v3Secret)!==proposal.keyCommitment){
    throw new Error('DM V3 upgrade key does not match its committed proposal.');
  }
  const v2Secret=await getLocalConversationSecret(conversationId,proposal.sourceKeyVersion)
    ??await loadConversationSecretForCurrentDevice(conversationId,proposal.sourceKeyVersion,false,'v2');
  if(!v2Secret)return; // Newly approved devices can obtain the historical key later.
  await verifyV3Proposal(conversationId,manifest,proposal,v2Secret,false);
  if(!v3MacEquals(v3AcceptanceMac(v2Secret,proposalTranscript(conversationId,proposal),proposal.acceptorUserId),proposal.acceptanceMac)){
    throw new Error('The other participant\'s DM V3 acceptance could not be authenticated.');
  }
  verifiedCommittedProposals.add(cacheKey);
}
const lastBackgroundSyncAt = new Map<string, number>();
const BACKGROUND_SYNC_GAP_MS = 30_000;
export function scheduleTrustedDeviceKeySync(conversationId:string,keyVersion:number,secret:string){const userId=useAuthStore.getState().user?.id; if(!userId)return; const key=`${userId}:${conversationId}:${keyVersion}`; const now=Date.now(); if(now-(lastBackgroundSyncAt.get(key)??0)<BACKGROUND_SYNC_GAP_MS)return; lastBackgroundSyncAt.set(key,now); void syncTrustedDeviceKeysForConversation(conversationId,keyVersion,secret,userId).catch(()=>{});}
export async function ensureNewConversationSecret(conversationId:string){
  const session=captureAccountSession();
  const userId=session.user?.id;
  if(!userId)throw new Error('No active account for DM key');
  const assertCurrent=()=>{if(!session.isCurrent())throw new Error('Account changed during DM key activation.');};
  const deviceId=await registerCurrentDevice();
  assertCurrent();
  const manifest=await fetchDMKeyManifest(conversationId);
  assertCurrent();
  if(manifest.activeKeyVersion!=null)return null;
  const suite=canInitiateDMV3()?'v3':'v2';
  if(suite==='v3'&&manifest.activeSuite===undefined)throw new Error('Central must be updated before starting a V3 DM.');
  const targets=manifest.devices.filter(d=>d.dmTrustState==='trusted'&&d.dmPublicKey&&(suite==='v2'||d.dmPqPublicKey));
  if(!targets.length)return null;
  const participantUserIds=manifest.participantUserIds??[...new Set(manifest.devices.map(d=>d.userId))];
  const readyUsers=new Set(targets.map(d=>d.userId));
  if(!participantUserIds.every(u=>readyUsers.has(u)))return null;
  if(!targets.some(d=>d.id===deviceId))return null;
  const secret=bytesToBase64(getRandomBytes(32));
  const keyVersion=1;
  const wrappedKeys=await wrapSecretsForDevices(secret,targets,conversationId,keyVersion,suite);
  assertCurrent();
  try{
    await createAuthenticatedApi().post(`/api/dms/conversations/${conversationId}/keys`,{sourceDeviceId:deviceId,keyVersion,suite,wrappedKeys});
  }catch(err){
    assertCurrent();
    const response=(err as {response?:{status?:number;data?:{code?:string}}})?.response;
    if(response?.status===409&&['DM_V2_PARTICIPANT_UNREADY','DM_V3_PARTICIPANT_UNREADY','DM_V3_DEVICE_UNREADY'].includes(response.data?.code??''))return null;
    if(response?.status===409&&response.data?.code==='DM_KEY_ALREADY_ACTIVE'){
      // Another participant activated a different secret first. Only use the
      // winner's server-held envelope, never the losing locally generated key.
      const latest=await fetchDMKeyManifest(conversationId);
      assertCurrent();
      if(latest.activeKeyVersion==null)throw err;
      const winner=await loadConversationSecretForCurrentDevice(conversationId,latest.activeKeyVersion,true,latest.activeSuite??'v2');
      assertCurrent();
      if(!winner)throw new Error('This device does not have the active DM key yet. Approve this device or recover the key in this chat.');
      return {secret:winner,keyVersion:latest.activeKeyVersion};
    }
    throw err;
  }
  assertCurrent();
  await save(conversationId,keyVersion,secret,userId,deviceId);
  assertCurrent();
  return {secret,keyVersion};
}
export async function loadConversationSecretForCurrentDevice(conversationId:string,keyVersion:number,forceRefresh=false,expectedSuite?:'v2'|'v3'){
  const session=captureAccountSession();
  const userId=session.user?.id;
  if(!userId)throw new Error('No active account for DM key');
  const assertCurrent=()=>{if(!session.isCurrent())throw new Error('Account changed during DM key retrieval.');};
  const existing=forceRefresh?null:await getLocalConversationSecret(conversationId,keyVersion);
  assertCurrent();
  if(existing){scheduleTrustedDeviceKeySync(conversationId,keyVersion,existing); return existing;}
  const deviceId=await registerCurrentDevice();
  assertCurrent();
  const res=await createAuthenticatedApi().get<{keys:Array<{keyVersion:number;wrappedConversationSecret:string}>}>(
    `/api/dms/conversations/${conversationId}/keys/me`,{params:{deviceId}});
  assertCurrent();
  const wrapped=res.data.keys.find(k=>k.keyVersion===keyVersion);
  if(!wrapped)return null;
  if(expectedSuite){
    const envelopeVersion=(JSON.parse(wrapped.wrappedConversationSecret) as {v?:unknown}).v;
    if(envelopeVersion!==(expectedSuite==='v3'?3:1))throw new Error('DM key envelope does not match the active encryption suite.');
  }
  const secret=await unwrapSecret(wrapped.wrappedConversationSecret,conversationId,keyVersion,deviceId);
  assertCurrent();
  await save(conversationId,keyVersion,secret,userId,deviceId);
  assertCurrent();
  if(!forceRefresh)scheduleTrustedDeviceKeySync(conversationId,keyVersion,secret);
  return secret;
}
export async function retryCurrentDeviceDMKey(conversationId:string,keyVersion?:number){const manifest=await fetchDMKeyManifest(conversationId); const version=keyVersion??manifest.activeKeyVersion; if(version==null)return null; const deviceId=await getLocalDeviceId(); if(!manifest.devices.some(d=>d.id===deviceId&&d.hasWrappedKeyVersions.includes(version)))return null; const suite=version===manifest.activeKeyVersion?(manifest.activeSuite??'v2'):'v2'; return loadConversationSecretForCurrentDevice(conversationId,version,true,suite);}

async function backfillMissingTrustedDeviceKeys(manifest:DMKeyManifest,secret:string,keyVersion=manifest.activeKeyVersion,suite:'v2'|'v3'=manifest.activeSuite??'v2'){
  if(keyVersion==null)return;
  const session=captureAccountSession();
  const userId=session.user?.id;
  if(!userId||session.user?.accountType!=='central')return;
  useDMKeyReverificationStore.getState().setAccountId(userId);
  const sourceDeviceId=await getLocalDeviceId();
  if(!session.isCurrent())return;
  const sourceDevice=manifest.devices.find(d=>d.id===sourceDeviceId&&d.userId===userId);
  if(!sourceDevice||!sourceDevice.hasWrappedKeyVersions.includes(keyVersion))return;
  const missing=manifest.devices.filter(d=>d.dmTrustState==='trusted'&&d.dmPublicKey&&(suite==='v2'||d.dmPqPublicKey)&&!d.hasWrappedKeyVersions.includes(keyVersion)&&d.userId===userId);
  if(!missing.length)return;
  const recentlySelfApproved=missing.find(d=>d.userId===userId&&d.id!==sourceDeviceId&&d.trustedByDeviceId===d.id&&typeof d.trustedAt==='number'&&Date.now()-d.trustedAt*1000>=0&&Date.now()-d.trustedAt*1000<=RECENT_DEVICE_TRUST_MS);
  if(recentlySelfApproved)useDMKeyReverificationStore.getState().notePasskeyApprovedDevice(userId,recentlySelfApproved.id);
  const wrappedKeys=await wrapSecretsForDevices(secret,missing,manifest.conversationId,keyVersion,suite);
  if(!session.isCurrent())return;
  const targetIds=missing.map(d=>d.id);
  try{
    await createAuthenticatedApi().post(`/api/dms/conversations/${manifest.conversationId}/keys`,{sourceDeviceId,keyVersion,suite,wrappedKeys});
    if(session.isCurrent())useDMKeyReverificationStore.getState().clearForTargets(userId,targetIds);
  }catch(error){
    const proofRequired=Boolean((error as {response?:{data?:{proofRequired?:boolean}}})?.response?.data?.proofRequired);
    if(proofRequired&&session.isCurrent())useDMKeyReverificationStore.getState().markProofRequired(userId,targetIds);
    throw error;
  }
}
async function backfillOwnHistoricalKeys(manifest:DMKeyManifest){
  if(manifest.activeSuite!=='v3'||!manifest.activeProposalId||manifest.activeKeyVersion==null)return;
  const userId=useAuthStore.getState().user?.id;
  if(!userId)return;
  const sourceDeviceId=await getLocalDeviceId();
  const source=manifest.devices.find(device=>device.id===sourceDeviceId&&device.userId===userId);
  if(!source)return;
  for(const oldKeyVersion of source.hasWrappedKeyVersions.filter(version=>version<manifest.activeKeyVersion!)){
    const missing=manifest.devices.some(device=>device.userId===userId&&device.dmTrustState==='trusted'&&
      device.dmPublicKey&&!device.hasWrappedKeyVersions.includes(oldKeyVersion));
    if(!missing)continue;
    const historicalSecret=await loadConversationSecretForCurrentDevice(manifest.conversationId,oldKeyVersion,true,'v2');
    if(historicalSecret)await backfillMissingTrustedDeviceKeys(manifest,historicalSecret,oldKeyVersion,'v2');
  }
}
export async function syncTrustedDeviceKeysForConversation(conversationId:string,keyVersion:number,secret:string,expectedUserId?:string){
  const session=captureAccountSession();
  if(!session.user||(expectedUserId&&session.user.id!==expectedUserId))return;
  const manifest=await fetchDMKeyManifest(conversationId);
  if(!session.isCurrent())return;
  const suite=manifest.activeKeyVersion===keyVersion?(manifest.activeSuite??'v2'):
    manifest.activeSuite==='v3'&&manifest.activeProposalId&&manifest.activeKeyVersion!==null&&keyVersion<manifest.activeKeyVersion?'v2':null;
  if(!suite)return;
  // A cached key may predate a Central restore. Never wrap it for another
  // device until this device's active server envelope confirms the same key.
  const activeSecret=await loadConversationSecretForCurrentDevice(conversationId,keyVersion,true,suite);
  if(!session.isCurrent())return;
  if(!activeSecret||activeSecret!==secret)throw new Error('This device has a different DM key than Central. Keep its data and use key recovery.');
  await backfillMissingTrustedDeviceKeys(manifest,activeSecret,keyVersion,suite);
}
export async function shareDMKeyForRecovery(request:DMKeyRecoveryRequest){
  const session=captureAccountSession();
  const manifest=await fetchDMKeyManifest(request.conversationId);
  if(!session.isCurrent())throw new Error('Account changed.');
  if(manifest.activeKeyVersion!==request.keyVersion&&!(manifest.activeSuite==='v3'&&manifest.activeProposalId&&manifest.activeKeyVersion!==null&&request.keyVersion<manifest.activeKeyVersion))throw new Error('The DM key changed. Ask for recovery again.');
  const sourceDeviceId=await getLocalDeviceId();
  const source=manifest.devices.find(d=>d.id===sourceDeviceId&&d.userId===request.approverUserId&&d.hasWrappedKeyVersions.includes(request.keyVersion));
  const target=manifest.devices.find(d=>d.id===request.requesterDeviceId&&d.userId===request.requesterUserId&&d.dmTrustState==='trusted'&&d.dmPublicKey);
  if(!source||!target)throw new Error('This device cannot share the requested DM key.');
  const suite=manifest.activeKeyVersion===request.keyVersion?(manifest.activeSuite??'v2'):'v2';
  const secret=await loadConversationSecretForCurrentDevice(request.conversationId,request.keyVersion,true,suite);
  if(!secret)throw new Error('This device does not have the DM key.');
  const wrappedConversationSecret=await wrapSecretForDevice(secret,target,request.conversationId,request.keyVersion,suite);
  if(!session.isCurrent())throw new Error('Account changed.');
  await createAuthenticatedApi().post(`/api/dms/conversations/${request.conversationId}/keys`,{sourceDeviceId,keyVersion:request.keyVersion,suite,recoveryRequestId:request.id,wrappedKeys:[{deviceId:target.id,wrappedConversationSecret}]});
}
export async function syncKnownConversationKeys(){
  const session=captureAccountSession();
  if(!session.user||session.user.accountType!=='central')return;
  const {useDMStore}=await import('@/stores/dmStore');
  if(!session.isCurrent())return;
  if(!useDMStore.getState().conversations.length)await useDMStore.getState().fetchConversations();
  for(const conversation of useDMStore.getState().conversations){
    if(!session.isCurrent())return;
    try{
      const manifest=await fetchDMKeyManifest(conversation.id);
      if(manifest.activeKeyVersion==null)continue;
      const localSecret=await getLocalConversationSecret(conversation.id,manifest.activeKeyVersion);
      if(!localSecret)continue;
      const activeSecret=await loadConversationSecretForCurrentDevice(conversation.id,manifest.activeKeyVersion,true,manifest.activeSuite??'v2');
      if(!session.isCurrent())return;
      if(activeSecret===localSecret){
        await backfillMissingTrustedDeviceKeys(manifest,activeSecret);
        await backfillOwnHistoricalKeys(manifest);
      }
    }catch{
      // Continue syncing the other conversations; a later pass can retry this one.
    }
  }
}
export async function getConversationSecretForSend(conversationId:string){
  const session=captureAccountSession();
  const assertCurrent=()=>{if(!session.isCurrent())throw new Error('Account changed during DM send.');};
  await registerCurrentDevice();
  assertCurrent();
  const manifest=await fetchDMKeyManifest(conversationId);
  assertCurrent();
  if(manifest.activeKeyVersion!=null){
    const secret=await loadConversationSecretForCurrentDevice(conversationId,manifest.activeKeyVersion,true,manifest.activeSuite??'v2');
    assertCurrent();
    if(!secret)throw new Error('This device does not have the active DM key yet. Approve this device or recover the key in this chat.');
    if(manifest.activeSuite==='v3')await verifyCommittedV3Upgrade(conversationId,manifest,secret);
    // Distributing keys can require a fresh device proof; that cannot block a
    // send by a device that already has the active secret.
    await backfillMissingTrustedDeviceKeys(manifest,secret).catch(()=>{});
    await backfillOwnHistoricalKeys(manifest).catch(()=>{});
    assertCurrent();
    return {secret,keyVersion:manifest.activeKeyVersion};
  }
  const activated=await ensureNewConversationSecret(conversationId);
  assertCurrent();
  return activated;
}
