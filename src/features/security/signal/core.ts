/**
 * The Signal protocol, as SKY uses it (Phase 4, ADR-017).
 *
 * All cryptography is done by Signal's official libsignal (no SKY crypto code):
 *   - iOS/Android: the `sky-signal` Expo module wraps libsignal's Swift/Java API.
 *   - Tests: the same calls run on @signalapp/libsignal-client (Node).
 * Both are pinned to the 0.86 release line.
 *
 * The core is STATELESS: every call receives the records it needs and returns
 * the updated ones, and the caller persists them in the encrypted database.
 * That keeps the native bridge tiny and identical on every platform.
 *
 * Identity trust is decided by the caller (see `policy.ts`): the core accepts any
 * peer identity and reports it, and the caller compares it with what it stored.
 */
export type Bytes = Uint8Array;

export type LocalIdentity = { identityKeyPair: Bytes; registrationId: number };
export type PeerAddress = { name: string; deviceId: number };
export type CipherType = 'prekey' | 'whisper';
/** What `encrypt` produced: a plain Signal message, or one wrapped in sealed sender. */
export type OutType = CipherType | 'sealed';

export type SignedKey = { id: number; publicKey: Bytes; signature: Bytes };
export type PublicBundle = {
  registrationId: number;
  deviceId: number;
  identityKey: Bytes;
  signedPreKey: SignedKey;
  kyberPreKey: SignedKey;
  preKey?: { id: number; publicKey: Bytes };
};

export type NewKey = { id: number; record: Bytes; publicKey: Bytes };
export type NewSignedKey = NewKey & { signature: Bytes };

export interface SignalCore {
  newIdentity(): Promise<LocalIdentity & { identityKey: Bytes }>;
  newSignedPreKey(identityKeyPair: Bytes, id: number, now: number): Promise<NewSignedKey>;
  /** ML-KEM (Kyber) prekey, signed by the identity key: post-quantum part of PQXDH. */
  newKyberPreKey(identityKeyPair: Bytes, id: number, now: number): Promise<NewSignedKey>;
  newPreKeys(startId: number, count: number): Promise<NewKey[]>;

  /**
   * Encrypt for a peer. With no session yet, `bundle` (from the server) starts one.
   * With `senderCertificate`, the message is wrapped in sealed sender (type 'sealed'):
   * the relay can't see who sent it; the recipient learns it from the certificate.
   */
  encrypt(i: {
    local: LocalIdentity; peer: PeerAddress; session: Bytes | null; bundle?: PublicBundle;
    plaintext: Bytes; now: number; senderCertificate?: Bytes;
  }): Promise<{ type: OutType; body: Bytes; session: Bytes; peerIdentity: Bytes }>;

  /**
   * Unwrap a sealed-sender message addressed to me: checks the sender certificate
   * against the trust root and its expiry, and that the certificate's key is the one
   * that sealed it. Returns who sent it and the inner Signal message to `decrypt`.
   */
  openSealed(i: { local: LocalIdentity; body: Bytes; trustRoot: Bytes; now: number }): Promise<{
    sender: PeerAddress; senderIdentity: Bytes; type: CipherType; body: Bytes;
  }>;

  /** A one-off EC key pair (the provisioning key when linking a device). */
  newKeyPair(): Promise<{ publicKey: Bytes; privateKey: Bytes }>;
  /** HPKE (RFC 9180) as libsignal implements it: seal to a public key… */
  hpkeSeal(publicKey: Bytes, plaintext: Bytes, info: string): Promise<Bytes>;
  /** …and open with the private key. Throws if it doesn't authenticate. */
  hpkeOpen(privateKey: Bytes, ciphertext: Bytes, info: string): Promise<Bytes>;

  /** Which of my prekeys a first message uses, so the caller can load only those. */
  preKeyIds(body: Bytes): Promise<{ preKeyId: number | null; signedPreKeyId: number }>;

  decrypt(i: {
    local: LocalIdentity; peer: PeerAddress; session: Bytes | null; type: CipherType; body: Bytes;
    preKey?: Bytes; signedPreKeys: Bytes[]; kyberPreKeys: Bytes[];
  }): Promise<{ plaintext: Bytes; session: Bytes; peerIdentity: Bytes; usedPreKeyId: number | null; usedKyberPreKeyId: number | null }>;

  /** Signal's 60-digit safety number and the QR payload, same on both phones. */
  safetyNumber(i: { localName: string; localIdentity: Bytes; peerName: string; peerIdentity: Bytes }): Promise<{ digits: string; scannable: Bytes }>;
  /**
   * True if a scanned QR payload matches the safety number of these two keys
   * (libsignal recomputes it and compares, including the format version).
   */
  compareScannable(i: { localName: string; localIdentity: Bytes; peerName: string; peerIdentity: Bytes; scanned: Bytes }): Promise<boolean>;
}

/** Signal's own parameters for safety numbers. */
export const FINGERPRINT_ITERATIONS = 5200;
export const FINGERPRINT_VERSION = 2;
