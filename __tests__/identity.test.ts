/// <reference types="jest" />
import { ed25519 } from '@noble/curves/ed25519.js';
import { b64url, fromB64url } from '@/lib/b64';
import { createDeviceKey, deviceKeyFromSecret, proofMessage, signProof, verifyProof } from '@/features/identity/deviceKey';
import { skyIdFromPublicKey } from '@/features/identity/skyId';
import { parseRecoveryKey, pinVerifier, recoveryVerifier, PIN_KDF } from '@/features/identity/secrets';
import { parseQrLink } from '@/features/identity/api';
import { generateRecoveryKey } from '@/features/identity/codes';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ getRandomBytes: (n: number) => require('crypto').randomBytes(n) }));
jest.mock('expo-secure-store', () => ({}));

const rng = (n: number) => new Uint8Array(require('crypto').randomBytes(n)); // eslint-disable-line @typescript-eslint/no-require-imports

describe('base64url', () => {
  it('round-trips every length and matches the RFC alphabet', () => {
    for (let n = 0; n < 40; n++) {
      const b = rng(n);
      expect(fromB64url(b64url(b))).toEqual(b);
      expect(b64url(b)).toBe(Buffer.from(b).toString('base64url'));
    }
  });
  it('rejects garbage', () => {
    expect(() => fromB64url('ab+c')).toThrow();
    expect(() => fromB64url('a')).toThrow();
  });
});

describe('device key', () => {
  it('signs proofs the server format expects', () => {
    const k = createDeviceKey(rng);
    expect(k.publicKey).toHaveLength(32);
    expect(proofMessage(['register', 'n0nce', 'mira', 'pk'])).toBe('SKY-v1|register|n0nce|mira|pk');
    const sig = signProof(k, ['login', 'abc', 'dev']);
    expect(verifyProof(k.publicKey, ['login', 'abc', 'dev'], fromB64url(sig))).toBe(true);
    expect(verifyProof(k.publicKey, ['login', 'abd', 'dev'], fromB64url(sig))).toBe(false);
  });
  it('restores the same public key from the stored secret', () => {
    const k = createDeviceKey(rng);
    expect(deviceKeyFromSecret(k.secretKey).publicKey).toEqual(k.publicKey);
  });
  it('matches RFC 8032 test 1', () => {
    const sk = Uint8Array.from(Buffer.from('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60', 'hex'));
    expect(Buffer.from(ed25519.getPublicKey(sk)).toString('hex')).toBe('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a');
  });
});

describe('SKY ID', () => {
  it('is the key fingerprint, identical to the server', () => {
    expect(skyIdFromPublicKey(new Uint8Array(32).fill(7))).toBe('SKY-S5G0-R061-ZC1Y');
    expect(skyIdFromPublicKey(createDeviceKey(rng).publicKey)).toMatch(/^SKY-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  });
});

describe('recovery key', () => {
  it('accepts sloppy typing of the same key', () => {
    const key = generateRecoveryKey(rng);
    const sloppy = key.toLowerCase().replace(/ /g, '-').replace(/0/g, 'o').replace(/1/g, 'l');
    expect(parseRecoveryKey(sloppy)).toBe(key.replace(/ /g, ''));
    expect(recoveryVerifier(sloppy)).toEqual(recoveryVerifier(key));
  });
  it('different keys give different verifiers; bad keys are refused', () => {
    expect(recoveryVerifier(generateRecoveryKey(rng))).not.toEqual(recoveryVerifier(generateRecoveryKey(rng)));
    expect(parseRecoveryKey('ABCD')).toBeNull();
    expect(parseRecoveryKey('U'.repeat(32))).toBeNull();
    expect(() => recoveryVerifier('nope')).toThrow();
  });
});

describe('Registration Lock PIN', () => {
  it('derives a stable Argon2id verifier and enforces the parameter floor', async () => {
    const salt = new Uint8Array(16).fill(1);
    const a = await pinVerifier('123456', salt);
    expect(a).toHaveLength(32);
    expect(await pinVerifier('123456', salt)).toEqual(a);
    expect(await pinVerifier('123457', salt)).not.toEqual(a);
    await expect(pinVerifier('12345', salt)).rejects.toThrow();
    // A hostile server cannot talk the client down to a weak KDF.
    await expect(pinVerifier('123456', salt, { ...PIN_KDF, m: 1024 })).rejects.toThrow();
  }, 30_000);
});

describe('QR links', () => {
  it('accepts SKY links and bare tokens only', () => {
    const t = 'sky_qr_' + b64url(rng(24));
    expect(parseQrLink(`sky://add/${t}`)).toBe(t);
    expect(parseQrLink(` ${t} `)).toBe(t);
    expect(parseQrLink('https://evil.example/sky_qr_x')).toBeNull();
    expect(parseQrLink(`sky://add/${t}?x=1`)).toBeNull();
  });
});
