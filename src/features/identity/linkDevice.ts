/**
 * Both ends of device linking, on top of ./linking (formats) and the server's
 * /v1/links API. See linking.ts for the protocol.
 */
import { b64url, fromB64url } from '@/lib/b64';
import { ApiError, requestBytes } from '@/net/api';
import type { SignalCore } from '@/features/security/signal/core';
import { SignalStore } from '@/features/security/signal/store';
import type { SignalManager } from '@/features/security/signal/manager';
import { openBlob, sealBlob } from '@/features/media/blobCrypto';
import { strFromU8, strToU8 } from '@/features/messaging/utf8';
import { parseSnapshot, takeSnapshot } from '@/state/persist';
import type { State } from '@/state/types';
import { openEncryptedDb } from '@/storage/encryptedDb';
import { parseLinkQr, sealLinkPayload, type LinkPayload } from './linking';

/** Under the server's 2 MiB blob limit, with room for the encryption overhead. */
const MAX_HISTORY = 1_900_000;
const MAX_SEALED = 60 * 1024;

type Approver = {
  core: Pick<SignalCore, 'hpkeSeal'>;
  signal: Pick<SignalManager, 'peerIdentity'>;
  identity: { ikp: string; ik: string };
  account: { username: string; skyId: string };
  state: State;
  call: <T>(method: string, path: string, body?: unknown) => Promise<T>;
  token: () => Promise<string>;
  sign: (parts: string[]) => string;
};

/**
 * Existing device: approve the device whose QR was scanned. Hands over the Signal
 * identity, the keys I know (and which I verified), and my chats as an encrypted
 * blob that expires in 10 minutes.
 */
export async function approveLink(raw: string, d: Approver): Promise<void> {
  const q = parseLinkQr(raw);
  if (!q) throw new ApiError(400, 'not_a_link');
  const peers: LinkPayload['peers'] = [];
  for (const c of Object.values(d.state.contacts)) {
    if (!c.id.startsWith('u_')) continue;
    const p = await d.signal.peerIdentity(c.username);
    if (p && !p.needsApproval) peers.push({ name: c.username, ik: b64url(p.identityKey), verified: p.verified });
  }
  let history: LinkPayload['history'];
  const snap = strToU8(JSON.stringify(takeSnapshot(d.state, Date.now())));
  if (snap.length <= MAX_HISTORY) {
    const { sealed, key } = sealBlob(snap);
    const res = await requestBytes('POST', `/v1/blobs?to=${encodeURIComponent(d.account.username)}&ttl=600`, await d.token(), sealed);
    history = { blob: (JSON.parse(strFromU8(res)) as { id: string }).id, key: b64url(key) };
  }
  const payload: LinkPayload = { v: 1, username: d.account.username, skyId: d.account.skyId, ikp: d.identity.ikp, ik: d.identity.ik, peers, ...(history ? { history } : {}) };
  let sealed = await sealLinkPayload(d.core, q.provisioningKey, payload);
  if (sealed.length > MAX_SEALED) sealed = await sealLinkPayload(d.core, q.provisioningKey, { ...payload, peers: [] }); // keys are re-learned on first use
  await d.call('POST', `/v1/links/${q.linkId}/approve`, {
    device_public_key: q.deviceKey,
    signature: d.sign(['link', q.linkId, q.deviceKey]),
    sealed: b64url(sealed),
  });
}

/**
 * New device, once signed in: keep the keys I knew and verified, and my chats.
 * Written straight into the encrypted database before the app starts using it.
 */
export async function importLinked(p: LinkPayload, token: string): Promise<void> {
  const db = await openEncryptedDb();
  const store = new SignalStore(db);
  for (const peer of p.peers) {
    await store.observeIdentity(peer.name, fromB64url(peer.ik));
    if (peer.verified) await store.setVerified(peer.name, true);
  }
  if (!p.history) return;
  try {
    const sealed = await requestBytes('GET', `/v1/blobs/${encodeURIComponent(p.history.blob)}`, token);
    const data = openBlob(sealed, fromB64url(p.history.key));
    const json = data ? strFromU8(data) : null;
    if (json && parseSnapshot(json)) {
      await db.run('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', ['app_state', strToU8(json)]);
    }
  } catch {
    // History is a convenience: the device works without it.
  }
}
