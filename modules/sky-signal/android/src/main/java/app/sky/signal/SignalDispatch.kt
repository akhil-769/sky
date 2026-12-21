/*
 * The bridge's wire format: one operation name plus a JSON object, with byte
 * arrays as base64 strings. Shared by Android (SkySignalModule) and the JVM
 * tests; the iOS module implements the same format, and ../../../../../../../index.ts
 * is its only caller. Base64 is passed in because Android's and the desktop's
 * codecs differ on old Android versions.
 */
package app.sky.signal

import org.json.JSONArray
import org.json.JSONObject

class SignalDispatch(private val decode: (String) -> ByteArray, private val encode: (ByteArray) -> String) {
  private fun b(s: String): ByteArray = decode(s)
  private fun s(bytes: ByteArray): String = encode(bytes)
  private fun JSONObject.bytes(k: String) = b(getString(k))
  private fun JSONObject.bytesOrNull(k: String) = if (isNull(k) || !has(k)) null else b(getString(k))
  private fun JSONArray.bytesList() = (0 until length()).map { b(getString(it)) }

  private fun signed(o: JSONObject) = SignedKey(o.getInt("id"), o.bytes("publicKey"), o.bytes("signature"))

  private fun bundle(o: JSONObject) = PublicBundle(
    o.getInt("registrationId"),
    o.getInt("deviceId"),
    o.bytes("identityKey"),
    signed(o.getJSONObject("signedPreKey")),
    signed(o.getJSONObject("kyberPreKey")),
    o.optJSONObject("preKey")?.let { OneTimeKey(it.getInt("id"), it.bytes("publicKey")) },
  )

  private fun key(k: NewKey) = JSONObject()
    .put("id", k.id).put("record", s(k.record)).put("publicKey", s(k.publicKey))
    .also { o -> k.signature?.let { o.put("signature", s(it)) } }

  fun dispatch(op: String, a: JSONObject): Any = when (op) {
    "newIdentity" -> SignalCoreImpl.newIdentity().let {
      JSONObject().put("identityKeyPair", s(it.identityKeyPair)).put("identityKey", s(it.identityKey)).put("registrationId", it.registrationId)
    }
    "newSignedPreKey" -> key(SignalCoreImpl.newSignedPreKey(a.bytes("identityKeyPair"), a.getInt("id"), a.getLong("now")))
    "newKyberPreKey" -> key(SignalCoreImpl.newKyberPreKey(a.bytes("identityKeyPair"), a.getInt("id"), a.getLong("now")))
    "newPreKeys" -> JSONArray(SignalCoreImpl.newPreKeys(a.getInt("startId"), a.getInt("count")).map(::key))
    "encrypt" -> SignalCoreImpl.encrypt(
      a.bytes("identityKeyPair"), a.getInt("registrationId"), a.getString("peerName"), a.getInt("peerDeviceId"),
      a.bytesOrNull("session"), a.optJSONObject("bundle")?.let(::bundle), a.bytes("plaintext"), a.getLong("now"),
      a.bytesOrNull("senderCertificate"),
    ).let {
      JSONObject().put("type", it.type).put("body", s(it.body)).put("session", s(it.session)).put("peerIdentity", s(it.peerIdentity))
    }
    "openSealed" -> SignalCoreImpl.openSealed(
      a.bytes("identityKeyPair"), a.getInt("registrationId"), a.bytes("body"), a.bytes("trustRoot"), a.getLong("now"),
    ).let {
      JSONObject().put("senderName", it.senderName).put("senderDevice", it.senderDevice)
        .put("senderIdentity", s(it.senderIdentity)).put("type", it.type).put("body", s(it.body))
    }
    "newKeyPair" -> SignalCoreImpl.newKeyPair().let { JSONObject().put("publicKey", s(it.publicKey)).put("privateKey", s(it.privateKey)) }
    "hpkeSeal" -> JSONObject().put("ciphertext", s(SignalCoreImpl.hpkeSeal(a.bytes("publicKey"), a.bytes("plaintext"), a.getString("info"))))
    "hpkeOpen" -> JSONObject().put("plaintext", s(SignalCoreImpl.hpkeOpen(a.bytes("privateKey"), a.bytes("ciphertext"), a.getString("info"))))
    "preKeyIds" -> SignalCoreImpl.preKeyIds(a.bytes("body")).let {
      JSONObject().put("preKeyId", it.preKeyId ?: JSONObject.NULL).put("signedPreKeyId", it.signedPreKeyId)
    }
    "decrypt" -> SignalCoreImpl.decrypt(
      a.bytes("identityKeyPair"), a.getInt("registrationId"), a.getString("peerName"), a.getInt("peerDeviceId"),
      a.bytesOrNull("session"), a.getString("type"), a.bytes("body"), a.bytesOrNull("preKey"),
      a.getJSONArray("signedPreKeys").bytesList(), a.getJSONArray("kyberPreKeys").bytesList(),
    ).let {
      JSONObject().put("plaintext", s(it.plaintext)).put("session", s(it.session)).put("peerIdentity", s(it.peerIdentity))
        .put("usedPreKeyId", it.usedPreKeyId ?: JSONObject.NULL).put("usedKyberPreKeyId", it.usedKyberPreKeyId ?: JSONObject.NULL)
    }
    "safetyNumber" -> SignalCoreImpl.safetyNumber(
      a.getString("localName"), a.bytes("localIdentity"), a.getString("peerName"), a.bytes("peerIdentity"),
    ).let { JSONObject().put("digits", it.digits).put("scannable", s(it.scannable)) }
    "compareScannable" -> JSONObject().put(
      "equal",
      SignalCoreImpl.compareScannable(a.getString("localName"), a.bytes("localIdentity"), a.getString("peerName"), a.bytes("peerIdentity"), a.bytes("scanned")),
    )
    else -> throw IllegalArgumentException("unknown op")
  }
}
