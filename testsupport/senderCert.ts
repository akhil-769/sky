/**
 * Sender certificates for tests, made the way the server makes them
 * (server/src/sealed.rs): a trust root signs a server certificate, which signs
 * a short-lived certificate naming the sender (username, device, identity key).
 */
import * as S from '@signalapp/libsignal-client';

export function testTrustRoot() {
  const root = S.PrivateKey.generate();
  const server = S.PrivateKey.generate();
  const serverCert = S.ServerCertificate.new(1, server.getPublicKey(), root);
  return {
    trustRoot: new Uint8Array(root.getPublicKey().serialize()),
    issue(name: string, deviceId: number, identityKey: Uint8Array, expiresAt: number): Uint8Array {
      const c = S.SenderCertificate.new(name, null, deviceId, S.PublicKey.deserialize(Buffer.from(identityKey)), expiresAt, serverCert, server);
      return new Uint8Array(c.serialize());
    },
  };
}
