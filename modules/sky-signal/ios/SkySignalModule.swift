// SKY's Signal module for iOS: Signal's official LibSignalClient (0.86 line).
//
// UNTESTED PROTOTYPE: written against LibSignalClient v0.86.5's Swift API, but
// SKY's build machines have no macOS, so this file has never been compiled or
// run. The Android module implements the same bridge and is tested (unit tests,
// a Node interop run and a replay of the JS bridge transcript); this one must
// get the same treatment on a Mac before an iOS release. See ADR-017.
//
// Same wire format as SignalDispatch.kt: `call(op, json)`, byte arrays as
// standard base64, JSON back. All cryptography is libsignal's.

import ExpoModulesCore
import Foundation
import LibSignalClient

private let fingerprintIterations = 5200 // FINGERPRINT_ITERATIONS in core.ts
private let fingerprintVersion = 2 // FINGERPRINT_VERSION in core.ts

struct SignalBridgeError: Error, CustomStringConvertible {
  let description: String
}

/// One call's worth of state. Trust is decided by the TS SignalManager's policy,
/// which sees `peerIdentity`; here every identity is accepted and recorded.
private final class CallStore: IdentityKeyStore, PreKeyStore, SignedPreKeyStore, KyberPreKeyStore, SessionStore {
  let identity: IdentityKeyPair
  let registrationId: UInt32
  var session: SessionRecord?
  var peerIdentity: IdentityKey?
  var preKeys: [UInt32: PreKeyRecord] = [:]
  var signed: [UInt32: SignedPreKeyRecord] = [:]
  var kyber: [UInt32: KyberPreKeyRecord] = [:]
  var usedPreKeyId: UInt32?
  var usedKyberPreKeyId: UInt32?

  init(identity: IdentityKeyPair, registrationId: UInt32, session: SessionRecord?) {
    self.identity = identity
    self.registrationId = registrationId
    self.session = session
  }

  func identityKeyPair(context: StoreContext) throws -> IdentityKeyPair { identity }
  func localRegistrationId(context: StoreContext) throws -> UInt32 { registrationId }
  func saveIdentity(_ id: IdentityKey, for address: ProtocolAddress, context: StoreContext) throws -> IdentityChange {
    let prev = peerIdentity
    peerIdentity = id
    if let prev, prev != id { return .replacedExisting }
    return .newOrUnchanged
  }
  func isTrustedIdentity(_ id: IdentityKey, for address: ProtocolAddress, direction: Direction, context: StoreContext) throws -> Bool {
    if peerIdentity == nil { peerIdentity = id }
    return true
  }
  func identity(for address: ProtocolAddress, context: StoreContext) throws -> IdentityKey? { peerIdentity }

  func loadPreKey(id: UInt32, context: StoreContext) throws -> PreKeyRecord {
    guard let r = preKeys[id] else { throw SignalBridgeError(description: "unknown prekey") }
    return r
  }
  func storePreKey(_ record: PreKeyRecord, id: UInt32, context: StoreContext) throws { preKeys[id] = record }
  func removePreKey(id: UInt32, context: StoreContext) throws { usedPreKeyId = id; preKeys[id] = nil }

  func loadSignedPreKey(id: UInt32, context: StoreContext) throws -> SignedPreKeyRecord {
    guard let r = signed[id] else { throw SignalBridgeError(description: "unknown signed prekey") }
    return r
  }
  func storeSignedPreKey(_ record: SignedPreKeyRecord, id: UInt32, context: StoreContext) throws { signed[id] = record }

  func loadKyberPreKey(id: UInt32, context: StoreContext) throws -> KyberPreKeyRecord {
    guard let r = kyber[id] else { throw SignalBridgeError(description: "unknown kyber prekey") }
    return r
  }
  func storeKyberPreKey(_ record: KyberPreKeyRecord, id: UInt32, context: StoreContext) throws { kyber[id] = record }
  func markKyberPreKeyUsed(id: UInt32, signedPreKeyId: UInt32, baseKey: PublicKey, context: StoreContext) throws {
    usedKyberPreKeyId = id
  }

  func loadSession(for address: ProtocolAddress, context: StoreContext) throws -> SessionRecord? { session }
  func loadExistingSessions(for addresses: [ProtocolAddress], context: StoreContext) throws -> [SessionRecord] {
    session.map { [$0] } ?? []
  }
  func storeSession(_ record: SessionRecord, for address: ProtocolAddress, context: StoreContext) throws { session = record }
}

// MARK: - JSON helpers

private typealias J = [String: Any]

private func bytes(_ o: J, _ k: String) throws -> Data {
  guard let s = o[k] as? String, let d = Data(base64Encoded: s) else { throw SignalBridgeError(description: "bad \(k)") }
  return d
}
private func bytesOrNil(_ o: J, _ k: String) throws -> Data? {
  if o[k] == nil || o[k] is NSNull { return nil }
  return try bytes(o, k)
}
private func int(_ o: J, _ k: String) throws -> Int {
  guard let n = o[k] as? NSNumber else { throw SignalBridgeError(description: "bad \(k)") }
  return n.intValue
}
private func u32(_ o: J, _ k: String) throws -> UInt32 {
  let n = try int(o, k)
  guard n >= 0, n <= Int(UInt32.max) else { throw SignalBridgeError(description: "bad \(k)") }
  return UInt32(n)
}
private func string(_ o: J, _ k: String) throws -> String {
  guard let s = o[k] as? String else { throw SignalBridgeError(description: "bad \(k)") }
  return s
}
private func object(_ o: J, _ k: String) throws -> J {
  guard let v = o[k] as? J else { throw SignalBridgeError(description: "bad \(k)") }
  return v
}
private func b64(_ d: Data) -> String { d.base64EncodedString() }
private func date(_ ms: Int) -> Date { Date(timeIntervalSince1970: Double(ms) / 1000) }

private func key(id: UInt32, record: Data, publicKey: Data, signature: Data? = nil) -> J {
  var o: J = ["id": Int(id), "record": b64(record), "publicKey": b64(publicKey)]
  if let signature { o["signature"] = b64(signature) }
  return o
}

private func fingerprint(_ a: J) throws -> Fingerprint {
  try NumericFingerprintGenerator(iterations: fingerprintIterations).create(
    version: fingerprintVersion,
    localIdentifier: Data(try string(a, "localName").utf8),
    localKey: try PublicKey(try bytes(a, "localIdentity")),
    remoteIdentifier: Data(try string(a, "peerName").utf8),
    remoteKey: try PublicKey(try bytes(a, "peerIdentity"))
  )
}

private func bundle(_ o: J) throws -> PreKeyBundle {
  let spk = try object(o, "signedPreKey")
  let kyber = try object(o, "kyberPreKey")
  let identity = try IdentityKey(bytes: try bytes(o, "identityKey"))
  if let pre = o["preKey"] as? J {
    return try PreKeyBundle(
      registrationId: try u32(o, "registrationId"), deviceId: try u32(o, "deviceId"),
      prekeyId: try u32(pre, "id"), prekey: try PublicKey(try bytes(pre, "publicKey")),
      signedPrekeyId: try u32(spk, "id"), signedPrekey: try PublicKey(try bytes(spk, "publicKey")),
      signedPrekeySignature: try bytes(spk, "signature"), identity: identity,
      kyberPrekeyId: try u32(kyber, "id"), kyberPrekey: try KEMPublicKey(try bytes(kyber, "publicKey")),
      kyberPrekeySignature: try bytes(kyber, "signature"))
  }
  return try PreKeyBundle(
    registrationId: try u32(o, "registrationId"), deviceId: try u32(o, "deviceId"),
    signedPrekeyId: try u32(spk, "id"), signedPrekey: try PublicKey(try bytes(spk, "publicKey")),
    signedPrekeySignature: try bytes(spk, "signature"), identity: identity,
    kyberPrekeyId: try u32(kyber, "id"), kyberPrekey: try KEMPublicKey(try bytes(kyber, "publicKey")),
    kyberPrekeySignature: try bytes(kyber, "signature"))
}

// MARK: - Operations

func signalDispatch(_ op: String, _ a: J) throws -> Any {
  let ctx = NullContext()
  switch op {
  case "newIdentity":
    let kp = IdentityKeyPair.generate()
    // Signal's registration ids are 14-bit and never 0.
    return ["identityKeyPair": b64(kp.serialize()), "identityKey": b64(kp.identityKey.serialize()),
            "registrationId": Int(UInt32.random(in: 1...16380))] as J

  case "newSignedPreKey":
    let identity = try IdentityKeyPair(bytes: try bytes(a, "identityKeyPair"))
    let id = try u32(a, "id")
    let priv = PrivateKey.generate()
    let pub = priv.publicKey.serialize()
    let sig = identity.privateKey.generateSignature(message: pub)
    let rec = try SignedPreKeyRecord(id: id, timestamp: UInt64(try int(a, "now")), privateKey: priv, signature: sig)
    return key(id: id, record: rec.serialize(), publicKey: pub, signature: sig)

  case "newKyberPreKey":
    let identity = try IdentityKeyPair(bytes: try bytes(a, "identityKeyPair"))
    let id = try u32(a, "id")
    let kp = KEMKeyPair.generate()
    let pub = kp.publicKey.serialize()
    let sig = identity.privateKey.generateSignature(message: pub)
    let rec = try KyberPreKeyRecord(id: id, timestamp: UInt64(try int(a, "now")), keyPair: kp, signature: sig)
    return key(id: id, record: rec.serialize(), publicKey: pub, signature: sig)

  case "newPreKeys":
    let start = try u32(a, "startId")
    let count = try int(a, "count")
    guard (0...1000).contains(count) else { throw SignalBridgeError(description: "bad count") }
    return try (0..<UInt32(count)).map { i -> J in
      let priv = PrivateKey.generate()
      let rec = try PreKeyRecord(id: start + i, privateKey: priv)
      return key(id: start + i, record: rec.serialize(), publicKey: priv.publicKey.serialize())
    }

  case "encrypt":
    let session = try bytesOrNil(a, "session").map { try SessionRecord(bytes: $0) }
    let st = CallStore(identity: try IdentityKeyPair(bytes: try bytes(a, "identityKeyPair")),
                       registrationId: try u32(a, "registrationId"), session: session)
    let addr = try ProtocolAddress(name: try string(a, "peerName"), deviceId: try u32(a, "peerDeviceId"))
    let now = date(try int(a, "now"))
    if let b = a["bundle"] as? J {
      try processPreKeyBundle(try bundle(b), for: addr, sessionStore: st, identityStore: st, now: now, context: ctx)
    } else if session == nil {
      throw SignalBridgeError(description: "no session and no bundle")
    }
    let m = try signalEncrypt(message: try bytes(a, "plaintext"), for: addr, sessionStore: st, identityStore: st, now: now, context: ctx)
    var type = m.messageType == .preKey ? "prekey" : "whisper"
    var body = Data(m.serialize())
    if let cert = try bytesOrNil(a, "senderCertificate") {
      let content = try UnidentifiedSenderMessageContent(m, from: try SenderCertificate(cert), contentHint: .default, groupId: Data())
      body = Data(try sealedSenderEncrypt(content, for: addr, identityStore: st, context: ctx))
      type = "sealed"
    }
    guard let peer = st.peerIdentity, let out = st.session else { throw SignalBridgeError(description: "peer identity unknown") }
    return ["type": type, "body": b64(body),
            "session": b64(out.serialize()), "peerIdentity": b64(peer.serialize())] as J

  case "openSealed":
    let st = CallStore(identity: try IdentityKeyPair(bytes: try bytes(a, "identityKeyPair")),
                       registrationId: try u32(a, "registrationId"), session: nil)
    let usmc = try UnidentifiedSenderMessageContent(message: try bytes(a, "body"), identityStore: st, context: ctx)
    let cert = usmc.senderCertificate
    guard try cert.validate(trustRoot: try PublicKey(try bytes(a, "trustRoot")), time: UInt64(try int(a, "now"))) else {
      throw SignalBridgeError(description: "invalid sender certificate")
    }
    let type: String
    switch usmc.messageType {
    case .preKey: type = "prekey"
    case .whisper: type = "whisper"
    default: throw SignalBridgeError(description: "unsupported sealed content")
    }
    return ["senderName": cert.senderUuid, "senderDevice": Int(cert.deviceId), "senderIdentity": b64(Data(cert.publicKey.serialize())),
            "type": type, "body": b64(Data(usmc.contents))] as J

  case "newKeyPair":
    let k = PrivateKey.generate()
    return ["publicKey": b64(Data(k.publicKey.serialize())), "privateKey": b64(Data(k.serialize()))] as J

  case "hpkeSeal":
    let pk = try PublicKey(try bytes(a, "publicKey"))
    return ["ciphertext": b64(Data(try pk.seal(try bytes(a, "plaintext"), info: try string(a, "info"))))] as J

  case "hpkeOpen":
    let sk = try PrivateKey(try bytes(a, "privateKey"))
    return ["plaintext": b64(Data(try sk.open(try bytes(a, "ciphertext"), info: try string(a, "info"))))] as J

  case "preKeyIds":
    let m = try PreKeySignalMessage(bytes: try bytes(a, "body"))
    let pre: Any = try m.preKeyId().map { Int($0) } ?? NSNull()
    return ["preKeyId": pre, "signedPreKeyId": Int(m.signedPreKeyId)] as J

  case "decrypt":
    let session = try bytesOrNil(a, "session").map { try SessionRecord(bytes: $0) }
    let st = CallStore(identity: try IdentityKeyPair(bytes: try bytes(a, "identityKeyPair")),
                       registrationId: try u32(a, "registrationId"), session: session)
    if let p = try bytesOrNil(a, "preKey") { let r = try PreKeyRecord(bytes: p); st.preKeys[r.id] = r }
    for s in (a["signedPreKeys"] as? [String]) ?? [] {
      guard let d = Data(base64Encoded: s) else { throw SignalBridgeError(description: "bad signedPreKeys") }
      let r = try SignedPreKeyRecord(bytes: d); st.signed[r.id] = r
    }
    for s in (a["kyberPreKeys"] as? [String]) ?? [] {
      guard let d = Data(base64Encoded: s) else { throw SignalBridgeError(description: "bad kyberPreKeys") }
      let r = try KyberPreKeyRecord(bytes: d); st.kyber[r.id] = r
    }
    let addr = try ProtocolAddress(name: try string(a, "peerName"), deviceId: try u32(a, "peerDeviceId"))
    let body = try bytes(a, "body")
    let plaintext: Data
    switch try string(a, "type") {
    case "prekey":
      plaintext = try signalDecryptPreKey(message: try PreKeySignalMessage(bytes: body), from: addr, sessionStore: st,
                                          identityStore: st, preKeyStore: st, signedPreKeyStore: st, kyberPreKeyStore: st, context: ctx)
    case "whisper":
      guard session != nil else { throw SignalBridgeError(description: "no session") }
      plaintext = try signalDecrypt(message: try SignalMessage(bytes: body), from: addr, sessionStore: st, identityStore: st, context: ctx)
    default:
      throw SignalBridgeError(description: "bad type")
    }
    guard let peer = st.peerIdentity, let out = st.session else { throw SignalBridgeError(description: "peer identity unknown") }
    return ["plaintext": b64(plaintext), "session": b64(out.serialize()), "peerIdentity": b64(peer.serialize()),
            "usedPreKeyId": st.usedPreKeyId.map { Int($0) as Any } ?? NSNull(),
            "usedKyberPreKeyId": st.usedKyberPreKeyId.map { Int($0) as Any } ?? NSNull()] as J

  case "safetyNumber":
    let f = try fingerprint(a)
    return ["digits": f.displayable.formatted, "scannable": b64(f.scannable.encoding)] as J

  case "compareScannable":
    let equal = (try? fingerprint(a).scannable.compare(againstEncoding: try bytes(a, "scanned"))) ?? false
    return ["equal": equal] as J

  default:
    throw SignalBridgeError(description: "unknown op")
  }
}

@ExpoModule("SkySignal")
public class SkySignalModule: Module {
  @JS(.concurrent)
  func call(op: String, args: String) async throws -> String {
    do {
      guard let a = try JSONSerialization.jsonObject(with: Data(args.utf8)) as? J else {
        throw SignalBridgeError(description: "bad args")
      }
      let out = try signalDispatch(op, a)
      return String(decoding: try JSONSerialization.data(withJSONObject: out), as: UTF8.self)
    } catch {
      // Only the error's type crosses to JS: messages could quote key data.
      throw Exception(name: "SignalOperationException", description: "signal \(op) failed: \(type(of: error))")
    }
  }
}
