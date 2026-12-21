/*
 * SKY's SignalCore on Signal's official Java/Kotlin library (libsignal 0.86 line).
 *
 * This is the Android half of `src/features/security/signal/core.ts`: the same
 * stateless contract, call for call, as the Node implementation the tests use
 * (`testsupport/nodeSignalCore.ts`). Every call receives the records it needs and
 * returns the updated ones; nothing is kept here between calls. All cryptography
 * is libsignal's: this file only moves records in and out of its store API.
 *
 * Plain JVM code (no Android imports), so it is unit-tested on the desktop JVM
 * against `org.signal:libsignal-client` (see ../../../../../../jvm).
 */
package app.sky.signal

import java.time.Instant
import org.signal.libsignal.protocol.IdentityKey
import org.signal.libsignal.protocol.IdentityKeyPair
import org.signal.libsignal.protocol.SessionBuilder
import org.signal.libsignal.protocol.SessionCipher
import org.signal.libsignal.protocol.SignalProtocolAddress
import org.signal.libsignal.protocol.ecc.ECKeyPair
import org.signal.libsignal.protocol.ecc.ECPublicKey
import org.signal.libsignal.protocol.fingerprint.NumericFingerprintGenerator
import org.signal.libsignal.protocol.fingerprint.Fingerprint
import org.signal.libsignal.protocol.kem.KEMKeyPair
import org.signal.libsignal.protocol.kem.KEMKeyType
import org.signal.libsignal.protocol.kem.KEMPublicKey
import org.signal.libsignal.protocol.message.CiphertextMessage
import org.signal.libsignal.protocol.message.PreKeySignalMessage
import org.signal.libsignal.protocol.message.SignalMessage
import org.signal.libsignal.protocol.state.IdentityKeyStore
import org.signal.libsignal.protocol.state.KyberPreKeyRecord
import org.signal.libsignal.protocol.state.PreKeyBundle
import org.signal.libsignal.protocol.state.PreKeyRecord
import org.signal.libsignal.protocol.state.SessionRecord
import org.signal.libsignal.protocol.state.SignedPreKeyRecord
import org.signal.libsignal.protocol.state.impl.InMemorySignalProtocolStore
import org.signal.libsignal.protocol.util.KeyHelper

/** Must match FINGERPRINT_ITERATIONS / FINGERPRINT_VERSION in core.ts. */
const val FINGERPRINT_ITERATIONS = 5200
const val FINGERPRINT_VERSION = 2

class NewIdentity(val identityKeyPair: ByteArray, val identityKey: ByteArray, val registrationId: Int)
class NewKey(val id: Int, val record: ByteArray, val publicKey: ByteArray, val signature: ByteArray?)
class SignedKey(val id: Int, val publicKey: ByteArray, val signature: ByteArray)
class OneTimeKey(val id: Int, val publicKey: ByteArray)
class PublicBundle(
  val registrationId: Int,
  val deviceId: Int,
  val identityKey: ByteArray,
  val signedPreKey: SignedKey,
  val kyberPreKey: SignedKey,
  val preKey: OneTimeKey?,
)
class Encrypted(val type: String, val body: ByteArray, val session: ByteArray, val peerIdentity: ByteArray)
class PreKeyIds(val preKeyId: Int?, val signedPreKeyId: Int)
class Decrypted(
  val plaintext: ByteArray,
  val session: ByteArray,
  val peerIdentity: ByteArray,
  val usedPreKeyId: Int?,
  val usedKyberPreKeyId: Int?,
)
class SafetyNumber(val digits: String, val scannable: ByteArray)

/**
 * One call's worth of state. Trust is decided by the caller's policy (policy in
 * the TS SignalManager), which sees `peerIdentity`; here every identity is
 * accepted and recorded, exactly like the Node store.
 */
private class CallStore(identity: IdentityKeyPair, registrationId: Int) :
  InMemorySignalProtocolStore(identity, registrationId) {
  var peerIdentity: IdentityKey? = null
  var usedPreKeyId: Int? = null
  var usedKyberPreKeyId: Int? = null

  override fun saveIdentity(address: SignalProtocolAddress, identityKey: IdentityKey): IdentityKeyStore.IdentityChange {
    val prev = peerIdentity
    peerIdentity = identityKey
    return if (prev != null && prev != identityKey) {
      IdentityKeyStore.IdentityChange.REPLACED_EXISTING
    } else {
      IdentityKeyStore.IdentityChange.NEW_OR_UNCHANGED
    }
  }

  override fun isTrustedIdentity(
    address: SignalProtocolAddress,
    identityKey: IdentityKey,
    direction: IdentityKeyStore.Direction,
  ): Boolean {
    if (peerIdentity == null) peerIdentity = identityKey
    return true
  }

  override fun getIdentity(address: SignalProtocolAddress): IdentityKey? = peerIdentity

  override fun removePreKey(preKeyId: Int) {
    usedPreKeyId = preKeyId
    super.removePreKey(preKeyId)
  }

  override fun markKyberPreKeyUsed(kyberPreKeyId: Int, signedPreKeyId: Int, baseKey: ECPublicKey) {
    usedKyberPreKeyId = kyberPreKeyId
  }
}

object SignalCoreImpl {
  fun newIdentity(): NewIdentity {
    val kp = IdentityKeyPair.generate()
    // Signal's registration ids are 14-bit and never 0.
    return NewIdentity(kp.serialize(), kp.publicKey.serialize(), KeyHelper.generateRegistrationId(false))
  }

  fun newSignedPreKey(identityKeyPair: ByteArray, id: Int, now: Long): NewKey {
    val identity = IdentityKeyPair(identityKeyPair)
    val kp = ECKeyPair.generate()
    val pub = kp.publicKey.serialize()
    val signature = identity.privateKey.calculateSignature(pub)
    val rec = SignedPreKeyRecord(id, now, kp, signature)
    return NewKey(id, rec.serialize(), pub, signature)
  }

  fun newKyberPreKey(identityKeyPair: ByteArray, id: Int, now: Long): NewKey {
    val identity = IdentityKeyPair(identityKeyPair)
    val kp = KEMKeyPair.generate(KEMKeyType.KYBER_1024)
    val pub = kp.publicKey.serialize()
    val signature = identity.privateKey.calculateSignature(pub)
    val rec = KyberPreKeyRecord(id, now, kp, signature)
    return NewKey(id, rec.serialize(), pub, signature)
  }

  fun newPreKeys(startId: Int, count: Int): List<NewKey> {
    require(count in 0..1000) { "bad count" }
    return (0 until count).map { i ->
      val id = startId + i
      val kp = ECKeyPair.generate()
      NewKey(id, PreKeyRecord(id, kp).serialize(), kp.publicKey.serialize(), null)
    }
  }

  fun encrypt(
    identityKeyPair: ByteArray,
    registrationId: Int,
    peerName: String,
    peerDeviceId: Int,
    session: ByteArray?,
    bundle: PublicBundle?,
    plaintext: ByteArray,
    now: Long,
  ): Encrypted {
    val st = CallStore(IdentityKeyPair(identityKeyPair), registrationId)
    val addr = SignalProtocolAddress(peerName, peerDeviceId)
    if (session != null) st.storeSession(addr, SessionRecord(session))
    if (bundle != null) {
      val b = PreKeyBundle(
        bundle.registrationId,
        bundle.deviceId,
        bundle.preKey?.id ?: PreKeyBundle.NULL_PRE_KEY_ID,
        bundle.preKey?.let { ECPublicKey(it.publicKey) },
        bundle.signedPreKey.id,
        ECPublicKey(bundle.signedPreKey.publicKey),
        bundle.signedPreKey.signature,
        IdentityKey(bundle.identityKey),
        bundle.kyberPreKey.id,
        KEMPublicKey(bundle.kyberPreKey.publicKey),
        bundle.kyberPreKey.signature,
      )
      SessionBuilder(st, addr).process(b, Instant.ofEpochMilli(now))
    } else if (session == null) {
      throw IllegalStateException("no session and no bundle")
    }
    val m = SessionCipher(st, addr).encrypt(plaintext, Instant.ofEpochMilli(now))
    val type = if (m.type == CiphertextMessage.PREKEY_TYPE) "prekey" else "whisper"
    val peer = st.peerIdentity ?: throw IllegalStateException("peer identity unknown")
    return Encrypted(type, m.serialize(), st.loadSession(addr).serialize(), peer.serialize())
  }

  fun preKeyIds(body: ByteArray): PreKeyIds {
    val m = PreKeySignalMessage(body)
    return PreKeyIds(m.preKeyId.orElse(null), m.signedPreKeyId)
  }

  fun decrypt(
    identityKeyPair: ByteArray,
    registrationId: Int,
    peerName: String,
    peerDeviceId: Int,
    session: ByteArray?,
    type: String,
    body: ByteArray,
    preKey: ByteArray?,
    signedPreKeys: List<ByteArray>,
    kyberPreKeys: List<ByteArray>,
  ): Decrypted {
    val st = CallStore(IdentityKeyPair(identityKeyPair), registrationId)
    val addr = SignalProtocolAddress(peerName, peerDeviceId)
    if (session != null) st.storeSession(addr, SessionRecord(session))
    if (preKey != null) PreKeyRecord(preKey).let { st.storePreKey(it.id, it) }
    for (b in signedPreKeys) SignedPreKeyRecord(b).let { st.storeSignedPreKey(it.id, it) }
    for (b in kyberPreKeys) KyberPreKeyRecord(b).let { st.storeKyberPreKey(it.id, it) }
    val cipher = SessionCipher(st, addr)
    val plaintext = when (type) {
      "prekey" -> cipher.decrypt(PreKeySignalMessage(body))
      "whisper" -> {
        if (session == null) throw IllegalStateException("no session")
        cipher.decrypt(SignalMessage(body))
      }
      else -> throw IllegalArgumentException("bad type")
    }
    val peer = st.peerIdentity ?: throw IllegalStateException("peer identity unknown")
    return Decrypted(plaintext, st.loadSession(addr).serialize(), peer.serialize(), st.usedPreKeyId, st.usedKyberPreKeyId)
  }

  private fun fingerprint(localName: String, localIdentity: ByteArray, peerName: String, peerIdentity: ByteArray): Fingerprint =
    NumericFingerprintGenerator(FINGERPRINT_ITERATIONS).createFor(
      FINGERPRINT_VERSION,
      localName.toByteArray(Charsets.UTF_8),
      IdentityKey(localIdentity),
      peerName.toByteArray(Charsets.UTF_8),
      IdentityKey(peerIdentity),
    )

  fun safetyNumber(localName: String, localIdentity: ByteArray, peerName: String, peerIdentity: ByteArray): SafetyNumber {
    val f = fingerprint(localName, localIdentity, peerName, peerIdentity)
    return SafetyNumber(f.displayableFingerprint.displayText, f.scannableFingerprint.serialized)
  }

  /** libsignal recomputes the fingerprint and compares (version check included). */
  fun compareScannable(localName: String, localIdentity: ByteArray, peerName: String, peerIdentity: ByteArray, scanned: ByteArray): Boolean =
    try {
      fingerprint(localName, localIdentity, peerName, peerIdentity).scannableFingerprint.compareTo(scanned)
    } catch (e: Exception) {
      false
    }
}
