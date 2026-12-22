/**
 * Chat lock, Vault and decoy PIN: the keys.
 *
 * Each "space" (real, decoy) has its own X25519 key pair (NaCl box, tweetnacl).
 * The public key is stored in the clear in the keystore: it only lets SKY *add*
 * things to the space (a message for a locked chat arriving while it's locked).
 * Reading needs the secret key, which is stored only wrapped:
 *
 *   KEK     = Argon2id(PIN, salt)                  (@noble/hashes, OWASP profile)
 *   wrapped = nonce || secretbox(secretKey, nonce, KEK)
 *
 * The PIN is never stored, nor anything that checks it except the wrapped key
 * itself: a PIN is right if it opens one of the wrapped keys. Both PINs share
 * one salt, so unlocking costs a single slow derivation whichever PIN is typed.
 *
 * LIMITATION (documented): this protects against someone using the phone, not
 * against forensic analysis. The wrapped keys live in the OS keystore; with the
 * phone's keystore and enough time, 6-digit PINs can be tried offline.
 */
import nacl from 'tweetnacl';
import { argon2idAsync } from '@noble/hashes/argon2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { b64url, fromB64url } from '@/lib/b64';
import { secureRandomBytes, type RandomBytes } from '@/lib/random';
import { PIN_KDF, type PinKdf } from '@/features/identity/secrets';

export type Space = 'real' | 'decoy';
export const LOCK_PIN = /^\d{6}$/;

type Wrapped = { pub: string; wrapped: string };
/** What the keystore holds. No PIN, no PIN hash. */
export type LockRecord = { v: 1; salt: string; kdf: PinKdf; real: Wrapped; decoy?: Wrapped };
export type SpaceKeys = { space: Space; publicKey: Uint8Array; secretKey: Uint8Array };

export async function deriveKek(pin: string, salt: Uint8Array, kdf: PinKdf): Promise<Uint8Array> {
  if (!LOCK_PIN.test(pin)) throw new Error('PIN must be 6 digits');
  return argon2idAsync(utf8ToBytes(pin), salt, { m: kdf.m, t: kdf.t, p: kdf.p, dkLen: 32 });
}

function wrap(secretKey: Uint8Array, kek: Uint8Array, rng: RandomBytes): string {
  const nonce = rng(nacl.secretbox.nonceLength);
  const ct = nacl.secretbox(secretKey, nonce, kek);
  const out = new Uint8Array(nonce.length + ct.length);
  out.set(nonce); out.set(ct, nonce.length);
  return b64url(out);
}

function unwrap(w: Wrapped, kek: Uint8Array): SpaceKeys['secretKey'] | null {
  let b: Uint8Array;
  try { b = fromB64url(w.wrapped); } catch { return null; }
  const n = nacl.secretbox.nonceLength;
  if (b.length < n + nacl.secretbox.overheadLength) return null;
  const sk = nacl.secretbox.open(b.subarray(n), b.subarray(0, n), kek);
  if (!sk || sk.length !== nacl.box.secretKeyLength) return null;
  // The stored public key must belong to this secret key.
  const pub = nacl.box.keyPair.fromSecretKey(sk).publicKey;
  return b64url(pub) === w.pub ? sk : null;
}

function newSpace(kek: Uint8Array, rng: RandomBytes): { wrapped: Wrapped; keys: Omit<SpaceKeys, 'space'> } {
  const kp = nacl.box.keyPair.fromSecretKey(rng(nacl.box.secretKeyLength));
  return { wrapped: { pub: b64url(kp.publicKey), wrapped: wrap(kp.secretKey, kek, rng) }, keys: { publicKey: kp.publicKey, secretKey: kp.secretKey } };
}

/** First PIN: a new real space. */
export async function createLock(pin: string, rng: RandomBytes = secureRandomBytes, kdf: PinKdf = PIN_KDF): Promise<{ record: LockRecord; keys: SpaceKeys }> {
  const salt = rng(16);
  const kek = await deriveKek(pin, salt, kdf);
  const s = newSpace(kek, rng);
  return { record: { v: 1, salt: b64url(salt), kdf, real: s.wrapped }, keys: { space: 'real', ...s.keys } };
}

/** Which space this PIN opens, if any. One derivation, then both wrapped keys are tried. */
export async function openLock(record: LockRecord, pin: string): Promise<SpaceKeys | null> {
  if (!LOCK_PIN.test(pin)) return null;
  const kek = await deriveKek(pin, fromB64url(record.salt), record.kdf);
  for (const space of ['real', 'decoy'] as const) {
    const w = record[space];
    if (!w) continue;
    const sk = unwrap(w, kek);
    if (sk) return { space, publicKey: fromB64url(w.pub), secretKey: sk };
  }
  return null;
}

/** Change the real PIN (needs the real space open). The decoy keeps its own PIN. */
export async function rewrapReal(record: LockRecord, real: SpaceKeys, newPin: string, rng: RandomBytes = secureRandomBytes): Promise<LockRecord> {
  if (real.space !== 'real') throw new Error('not the real space');
  if (record.decoy && (await openLock(record, newPin))?.space === 'decoy') throw new Error('same_as_decoy');
  const kek = await deriveKek(newPin, fromB64url(record.salt), record.kdf);
  return { ...record, real: { pub: b64url(real.publicKey), wrapped: wrap(real.secretKey, kek, rng) } };
}

/** Add (or replace) the decoy space. It must not be the real PIN. */
export async function addDecoy(record: LockRecord, decoyPin: string, rng: RandomBytes = secureRandomBytes): Promise<{ record: LockRecord; keys: SpaceKeys }> {
  const kek = await deriveKek(decoyPin, fromB64url(record.salt), record.kdf);
  if (unwrap(record.real, kek)) throw new Error('same_as_real');
  const s = newSpace(kek, rng);
  return { record: { ...record, decoy: s.wrapped }, keys: { space: 'decoy', ...s.keys } };
}

export const removeDecoy = (record: LockRecord): LockRecord => { const { decoy: _d, ...rest } = record; return rest; };

export const publicKeyOf = (record: LockRecord, space: Space): Uint8Array | null => {
  const w = record[space];
  return w ? fromB64url(w.pub) : null;
};

/** Validate what the keystore returned; anything odd is treated as "no lock". */
export function parseLockRecord(json: string | null): LockRecord | null {
  if (!json) return null;
  try {
    const o = JSON.parse(json) as LockRecord;
    const ok = (w: unknown) => !!w && typeof (w as Wrapped).pub === 'string' && typeof (w as Wrapped).wrapped === 'string';
    if (o?.v !== 1 || typeof o.salt !== 'string' || !ok(o.real) || (o.decoy !== undefined && !ok(o.decoy))) return null;
    if (!o.kdf || o.kdf.m < PIN_KDF.m || o.kdf.t < PIN_KDF.t || o.kdf.p < 1) return null;
    return o;
  } catch { return null; }
}

// ── Lockout ──────────────────────────────────────────────────────────────────

export type Attempts = { fails: number; until: number };
export const NO_ATTEMPTS: Attempts = { fails: 0, until: 0 };

/** Four free tries, then 30 s, 1 min, 5 min, 15 min, 1 h, then doubling up to a day. */
export function lockoutAfter(fails: number): number {
  if (fails < 5) return 0;
  const steps = [30_000, 60_000, 300_000, 900_000, 3_600_000];
  const i = fails - 5;
  if (i < steps.length) return steps[i]!;
  return Math.min(86_400_000, 3_600_000 * 2 ** (i - steps.length + 1));
}

export function recordFailure(a: Attempts, now: number): Attempts {
  const fails = a.fails + 1;
  return { fails, until: now + lockoutAfter(fails) };
}

export const waitLeft = (a: Attempts, now: number) => Math.max(0, a.until - now);

/** Wipe after this many wrong PINs, if the person turned it on (off by default). */
export const WIPE_CHOICES = [0, 10, 15, 20] as const;
export type WipeAfter = (typeof WIPE_CHOICES)[number];
