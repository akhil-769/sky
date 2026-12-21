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
import java.util.Optional
import java.util.UUID
import org.signal.libsignal.metadata.SealedSessionCipher
import org.signal.libsignal.metadata.certificate.CertificateValidator
import org.signal.libsignal.metadata.certificate.SenderCertificate
import org.signal.libsignal.metadata.protocol.UnidentifiedSenderMessageContent
import org.signal.libsignal.protocol.ecc.ECPrivateKey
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
class Opened(val senderName: String, val senderDevice: Int, val senderIdentity: ByteArray, val type: String, val body: ByteArray)
class KeyPair(val publicKey: ByteArray, val privateKey: ByteArray)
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

/**
 * libsignal's own first step of sealed-sender decryption (unwrap to the inner
 * content without decrypting it). Its Java API only exposes the combined call,
 * which needs a stateful store; the JNI entry point is public in Java but
 * Kotlin-internal, so it is reached by name. R8 keeps native method names.
 */
private val decryptToUsmcMethod by lazy {
  Class.forName("org.signal.libsignal.internal.Native")
    .getMethod("SealedSessionCipher_DecryptToUsmc", ByteArray::class.java, IdentityKeyStore::class.java)
}

private fun decryptToUsmc(body: ByteArray, store: IdentityKeyStore): Long =
  try {
    decryptToUsmcMethod.invoke(null, body, store) as Long
  } catch (e: java.lang.reflect.InvocationTargetException) {
    throw e.targetException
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
    senderCertificate: ByteArray? = null,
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
    var type = if (m.type == CiphertextMessage.PREKEY_TYPE) "prekey" else "whisper"
    var body = m.serialize()
    if (senderCertificate != null) {
      val content = UnidentifiedSenderMessageContent(
        m, SenderCertificate(senderCertificate), UnidentifiedSenderMessageContent.CONTENT_HINT_DEFAULT, Optional.empty(),
      )
      // The local UUID is only used when decrypting (self-send check); sealing ignores it.
      body = SealedSessionCipher(st, UUID(0, 0), null, 1).encrypt(addr, content)
      type = "sealed"
    }
    val peer = st.peerIdentity ?: throw IllegalStateException("peer identity unknown")
    return Encrypted(type, body, st.loadSession(addr).serialize(), peer.serialize())
  }

  /**
   * Sealed sender, step one: unwrap with my identity key, then validate the sender
   * certificate against the trust root at `now`. libsignal checks that the
   * certificate's key is the key that sealed the message. The inner message is
   * decrypted by `decrypt` with the sender's session.
   */
  fun openSealed(identityKeyPair: ByteArray, registrationId: Int, body: ByteArray, trustRoot: ByteArray, now: Long): Opened {
    val st = CallStore(IdentityKeyPair(identityKeyPair), registrationId)
    val usmc = UnidentifiedSenderMessageContent(decryptToUsmc(body, st))
    val cert = usmc.senderCertificate
    CertificateValidator(ECPublicKey(trustRoot)).validate(cert, now)
    val type = when (usmc.type) {
      CiphertextMessage.PREKEY_TYPE -> "prekey"
      CiphertextMessage.WHISPER_TYPE -> "whisper"
      else -> throw IllegalArgumentException("unsupported sealed content")
    }
    return Opened(cert.senderUuid, cert.senderDeviceId, cert.key.serialize(), type, usmc.content)
  }

  fun newKeyPair(): KeyPair {
    val k = ECKeyPair.generate()
    return KeyPair(k.publicKey.serialize(), k.privateKey.serialize())
  }

  /** HPKE as libsignal implements it (RFC 9180). */
  fun hpkeSeal(publicKey: ByteArray, plaintext: ByteArray, info: String): ByteArray =
    ECPublicKey(publicKey).seal(plaintext, info, ByteArray(0))

  fun hpkeOpen(privateKey: ByteArray, ciphertext: ByteArray, info: String): ByteArray =
    ECPrivateKey(privateKey).open(ciphertext, info, ByteArray(0))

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
