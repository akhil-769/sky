/**
 * Device identity key: Ed25519 via @noble/curves (audited, constant-time,
 * no homemade crypto). The 32-byte secret comes from the OS CSPRNG and is kept
 * only in the OS keystore (src/storage/secure.ts). It never leaves the phone:
 * the server only ever sees the public key and signatures.
 *
 * Phase 4 adds the Signal-protocol identity and prekeys alongside this key.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { secureRandomBytes, type RandomBytes } from '@/lib/random';
import { b64url } from '@/lib/b64';

export type DeviceKey = { secretKey: Uint8Array; publicKey: Uint8Array };

export function createDeviceKey(rng: RandomBytes = secureRandomBytes): DeviceKey {
  const secretKey = rng(32);
  return { secretKey, publicKey: ed25519.getPublicKey(secretKey) };
}

export function deviceKeyFromSecret(secretKey: Uint8Array): DeviceKey {
  return { secretKey, publicKey: ed25519.getPublicKey(secretKey) };
}

/** Domain-separated proof string; must match server/src/routes/identity.rs. */
export function proofMessage(parts: string[]): string {
  return ['SKY-v1', ...parts].join('|');
}

export function signProof(key: DeviceKey, parts: string[]): string {
  return b64url(ed25519.sign(utf8ToBytes(proofMessage(parts)), key.secretKey));
}

export function verifyProof(publicKey: Uint8Array, parts: string[], signature: Uint8Array): boolean {
  return ed25519.verify(signature, utf8ToBytes(proofMessage(parts)), publicKey);
}
