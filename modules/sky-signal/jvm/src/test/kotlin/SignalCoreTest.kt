/*
 * The SignalCore contract on the Android implementation. Mirrors
 * __tests__/signal.test.ts (the Node implementation) test for test, and adds a
 * cross-implementation run against keys and messages made by the Node library.
 */
import app.sky.signal.NewIdentity
import app.sky.signal.NewKey
import app.sky.signal.OneTimeKey
import app.sky.signal.PublicBundle
import app.sky.signal.SignalCoreImpl as core
import app.sky.signal.SignedKey
import java.io.File
import java.util.Optional
import org.signal.libsignal.metadata.certificate.ServerCertificate
import org.signal.libsignal.protocol.IdentityKey
import org.signal.libsignal.protocol.ecc.ECKeyPair
import java.util.Base64
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import app.sky.signal.SignalDispatch
import org.json.JSONArray
import org.json.JSONObject
import org.junit.jupiter.api.Assumptions.assumeTrue

private const val NOW = 1_800_000_000_000L

private class Party(val name: String, withOneTime: Boolean = true) {
  val id: NewIdentity = core.newIdentity()
  val spk: NewKey = core.newSignedPreKey(id.identityKeyPair, 1, NOW)
  val kyber: NewKey = core.newKyberPreKey(id.identityKeyPair, 1, NOW)
  val pre: List<NewKey> = core.newPreKeys(1, 5)
  val bundle = PublicBundle(
    id.registrationId, 1, id.identityKey,
    SignedKey(spk.id, spk.publicKey, spk.signature!!),
    SignedKey(kyber.id, kyber.publicKey, kyber.signature!!),
    if (withOneTime) OneTimeKey(pre[0].id, pre[0].publicKey) else null,
  )

  fun encrypt(to: String, session: ByteArray?, text: String, bundle: PublicBundle? = null) =
    core.encrypt(id.identityKeyPair, id.registrationId, to, 1, session, bundle, text.toByteArray(), NOW)

  fun receive(from: Party, session: ByteArray?, type: String, body: ByteArray): app.sky.signal.Decrypted {
    val preKey = if (type == "prekey") pre.find { it.id == core.preKeyIds(body).preKeyId }?.record else null
    return core.decrypt(id.identityKeyPair, id.registrationId, from.name, 1, session, type, body, preKey, listOf(spk.record), listOf(kyber.record))
  }
}

class SignalCoreTest {
  @Test
  fun `starts a session from a bundle (PQXDH) and ratchets both ways`() {
    val alice = Party("alice")
    val bob = Party("bob")
    val m1 = alice.encrypt("bob", null, "hi bob", bob.bundle)
    assertEquals("prekey", m1.type)
    assertContentEquals(bob.id.identityKey, m1.peerIdentity)

    val r1 = bob.receive(alice, null, "prekey", m1.body)
    assertEquals("hi bob", String(r1.plaintext))
    assertEquals(1, r1.usedPreKeyId)
    assertEquals(1, r1.usedKyberPreKeyId)
    assertContentEquals(alice.id.identityKey, r1.peerIdentity)

    val m2 = bob.encrypt("alice", r1.session, "hey alice")
    assertEquals("whisper", m2.type)
    assertEquals("hey alice", String(alice.receive(bob, m1.session, "whisper", m2.body).plaintext))
  }

  @Test
  fun `works without a one-time prekey`() {
    val alice = Party("alice")
    val bob = Party("bob", withOneTime = false)
    val m1 = alice.encrypt("bob", null, "x", bob.bundle)
    val r1 = bob.receive(alice, null, "prekey", m1.body)
    assertEquals("x", String(r1.plaintext))
    assertNull(r1.usedPreKeyId)
  }

  @Test
  fun `handles out-of-order delivery, and refuses replays and tampering`() {
    val alice = Party("alice")
    val bob = Party("bob")
    val first = alice.encrypt("bob", null, "0", bob.bundle)
    var bs = bob.receive(alice, null, "prekey", first.body).session
    val reply = bob.encrypt("alice", bs, "ok")
    bs = reply.session
    var aSession = alice.receive(bob, first.session, "whisper", reply.body).session
    val msgs = listOf("a", "b", "c").map { t -> alice.encrypt("bob", aSession, t).also { aSession = it.session }.body }
    val c = bob.receive(alice, bs, "whisper", msgs[2])
    val a = bob.receive(alice, c.session, "whisper", msgs[0])
    assertEquals(listOf("c", "a"), listOf(String(c.plaintext), String(a.plaintext)))
    assertFailsWith<Exception> { bob.receive(alice, a.session, "whisper", msgs[0]) } // replay
    val tampered = msgs[1].copyOf().also { it[it.size - 12] = (it[it.size - 12].toInt() xor 1).toByte() }
    assertFailsWith<Exception> { bob.receive(alice, a.session, "whisper", tampered) }
  }

  @Test
  fun `rejects a bundle whose prekeys are not signed by its identity key`() {
    val alice = Party("alice")
    val bob = Party("bob")
    val mallory = Party("mallory")
    val b = bob.bundle
    val forged = PublicBundle(b.registrationId, b.deviceId, mallory.id.identityKey, b.signedPreKey, b.kyberPreKey, b.preKey)
    assertFailsWith<Exception> { alice.encrypt("bob", null, "x", forged) }
  }

  @Test
  fun `gives both people the same safety number, and it changes with the key`() {
    val alice = Party("alice")
    val bob = Party("bob")
    val bob2 = Party("bob")
    val a = core.safetyNumber("alice", alice.id.identityKey, "bob", bob.id.identityKey)
    val b = core.safetyNumber("bob", bob.id.identityKey, "alice", alice.id.identityKey)
    assertTrue(Regex("^\\d{60}$").matches(a.digits))
    assertEquals(a.digits, b.digits)
    assertTrue(core.compareScannable("alice", alice.id.identityKey, "bob", bob.id.identityKey, b.scannable))
    val changed = core.safetyNumber("alice", alice.id.identityKey, "bob", bob2.id.identityKey)
    assertNotEquals(a.digits, changed.digits)
    assertFalse(core.compareScannable("alice", alice.id.identityKey, "bob", bob2.id.identityKey, b.scannable))
    assertFalse(core.compareScannable("alice", alice.id.identityKey, "bob", bob.id.identityKey, byteArrayOf(1, 2, 3)))
  }

  @Test
  fun `seals the sender, and only a valid certificate for the sealing key opens`() {
    val alice = Party("alice"); val bob = Party("bob"); val mallory = Party("mallory")
    val root = ECKeyPair.generate(); val server = ECKeyPair.generate()
    val serverCert = ServerCertificate(root.privateKey, 1, server.publicKey)
    fun cert(key: ByteArray, exp: Long) = serverCert.issue(server.privateKey, "alice", Optional.empty(), 2, IdentityKey(key).publicKey, exp).serialized
    val trust = root.publicKey.serialize()
    val m1 = core.encrypt(alice.id.identityKeyPair, alice.id.registrationId, "bob", 1, null, bob.bundle, "sealed hi".toByteArray(), NOW, cert(alice.id.identityKey, NOW + 86_400_000))
    assertEquals("sealed", m1.type)
    val o = core.openSealed(bob.id.identityKeyPair, bob.id.registrationId, m1.body, trust, NOW)
    assertEquals("alice", o.senderName); assertEquals(2, o.senderDevice); assertEquals("prekey", o.type)
    assertContentEquals(alice.id.identityKey, o.senderIdentity)
    assertEquals("sealed hi", String(bob.receive(alice, null, o.type, o.body).plaintext))
    assertFailsWith<Exception> { core.openSealed(bob.id.identityKeyPair, bob.id.registrationId, m1.body, trust, NOW + 2 * 86_400_000) }
    assertFailsWith<Exception> { core.openSealed(bob.id.identityKeyPair, bob.id.registrationId, m1.body, ECKeyPair.generate().publicKey.serialize(), NOW) }
    assertFailsWith<Exception> { core.openSealed(mallory.id.identityKeyPair, mallory.id.registrationId, m1.body, trust, NOW) }
    val m2 = core.encrypt(alice.id.identityKeyPair, alice.id.registrationId, "bob", 1, m1.session, null, "x".toByteArray(), NOW, cert(mallory.id.identityKey, NOW + 86_400_000))
    assertFailsWith<Exception> { core.openSealed(bob.id.identityKeyPair, bob.id.registrationId, m2.body, trust, NOW) }
  }

  @Test
  fun `HPKE seals to a public key and opens only with its private key and info`() {
    val k = core.newKeyPair(); val other = core.newKeyPair()
    val ct = core.hpkeSeal(k.publicKey, "link payload".toByteArray(), "SKY link v1")
    assertEquals("link payload", String(core.hpkeOpen(k.privateKey, ct, "SKY link v1")))
    assertFailsWith<Exception> { core.hpkeOpen(other.privateKey, ct, "SKY link v1") }
    assertFailsWith<Exception> { core.hpkeOpen(k.privateKey, ct, "other") }
  }

  @Test
  fun `registration ids are 14-bit and never zero`() {
    repeat(50) { assertTrue(core.newIdentity().registrationId in 1..16380) }
  }

  /**
   * Cross-implementation: Node (libsignal-client for Node) made Alice and Bob and
   * sent Bob two first messages. Here, as Bob, we read them, answer, and also start
   * a fresh session of our own ("dave", keys made here) towards Node's Alice. The
   * Node half then checks our answers (see __tests__/signalInterop.test.ts).
   */
  @Test
  fun `interoperates with the Node implementation`() {
    val fixturePath = System.getenv("SKY_SIGNAL_FIXTURE")
    val replyPath = System.getenv("SKY_SIGNAL_REPLY")
    assumeTrue(fixturePath != null && replyPath != null, "set SKY_SIGNAL_FIXTURE and SKY_SIGNAL_REPLY")
    val f = JSONObject(File(fixturePath!!).readText())
    val b64 = Base64.getDecoder()
    val e64 = Base64.getEncoder()
    fun bytes(o: JSONObject, k: String) = b64.decode(o.getString(k))

    val bob = f.getJSONObject("bob")
    val alice = f.getJSONObject("alice")
    val bobIkp = bytes(bob, "identityKeyPair")
    val bobReg = bob.getInt("registrationId")
    val preKeys = bob.getJSONArray("preKeys").let { a -> (0 until a.length()).map { b64.decode(a.getString(it)) } }
    val msgs = f.getJSONArray("messages")

    var session: ByteArray? = null
    val texts = mutableListOf<String>()
    for (i in 0 until msgs.length()) {
      val m = msgs.getJSONObject(i)
      val body = bytes(m, "body")
      val type = m.getString("type")
      val preKey = if (type == "prekey") {
        val id = core.preKeyIds(body).preKeyId
        preKeys.getOrNull((id ?: 0) - 1)
      } else {
        null
      }
      val r = core.decrypt(bobIkp, bobReg, "alice", 1, session, type, body, preKey,
        listOf(bytes(bob, "signedPreKey")), listOf(bytes(bob, "kyberPreKey")))
      assertContentEquals(bytes(alice, "identityKey"), r.peerIdentity)
      session = r.session
      texts += String(r.plaintext)
    }
    assertEquals(f.getJSONArray("texts").let { a -> (0 until a.length()).map { a.getString(it) } }, texts)

    val reply = core.encrypt(bobIkp, bobReg, "alice", 1, session, null, "reply from kotlin".toByteArray(), NOW)
    assertEquals("whisper", reply.type)

    val dave = Party("dave")
    val ab = alice.getJSONObject("bundle")
    val aliceBundle = PublicBundle(
      ab.getInt("registrationId"), 1, bytes(alice, "identityKey"),
      ab.getJSONObject("signedPreKey").let { SignedKey(it.getInt("id"), bytes(it, "publicKey"), bytes(it, "signature")) },
      ab.getJSONObject("kyberPreKey").let { SignedKey(it.getInt("id"), bytes(it, "publicKey"), bytes(it, "signature")) },
      ab.getJSONObject("preKey").let { OneTimeKey(it.getInt("id"), bytes(it, "publicKey")) },
    )
    val fromDave = dave.encrypt("alice", null, "hello from kotlin", aliceBundle)
    assertEquals("prekey", fromDave.type)

    val sn = core.safetyNumber("bob", bob.let { bytes(it, "identityKey") }, "alice", bytes(alice, "identityKey"))
    File(replyPath!!).writeText(
      JSONObject()
        .put("reply", e64.encodeToString(reply.body))
        .put("dave", JSONObject().put("identityKey", e64.encodeToString(dave.id.identityKey)).put("body", e64.encodeToString(fromDave.body)))
        .put("safetyNumber", sn.digits)
        .put("scannable", e64.encodeToString(sn.scannable))
        .toString(),
    )
  }

  /**
   * The bridge format: every call the JS adapter made in the Jest contract run
   * (__tests__/signal.test.ts, through bridge.ts), replayed on SignalDispatch.
   * Calls that failed in Node must fail here; the rest must give the same
   * fields, and the same values wherever the result does not involve fresh
   * randomness.
   */
  @Test
  fun `replays the JS bridge transcript`() {
    val path = System.getenv("SKY_SIGNAL_BRIDGE")
    assumeTrue(path != null, "set SKY_SIGNAL_BRIDGE")
    val dispatch = SignalDispatch({ Base64.getDecoder().decode(it) }, { Base64.getEncoder().encodeToString(it) })
    val calls = JSONArray(File(path!!).readText())
    assertTrue(calls.length() > 50)
    val seen = mutableSetOf<String>()
    for (i in 0 until calls.length()) {
      val c = calls.getJSONObject(i)
      val op = c.getString("op")
      seen += op
      if (!c.getBoolean("ok")) {
        assertFailsWith<Exception>("call $i ($op) should fail") { dispatch.dispatch(op, c.getJSONObject("args")) }
        continue
      }
      val got = dispatch.dispatch(op, c.getJSONObject("args"))
      val want = c.get("result")
      when (op) {
        "preKeyIds", "safetyNumber", "compareScannable", "openSealed", "hpkeOpen" -> assertEquals(want.toString(), got.toString(), "call $i ($op)")
        "decrypt" -> {
          val w = want as JSONObject
          val g = got as JSONObject
          for (k in listOf("plaintext", "peerIdentity", "usedPreKeyId", "usedKyberPreKeyId")) {
            assertEquals(w.opt(k).toString(), g.opt(k).toString(), "call $i ($op) $k")
          }
          assertEquals(w.keySet(), g.keySet())
        }
        "newPreKeys" -> {
          val w = want as JSONArray
          val g = got as JSONArray
          assertEquals(w.length(), g.length())
          for (j in 0 until w.length()) {
            assertEquals(w.getJSONObject(j).keySet(), g.getJSONObject(j).keySet())
            assertEquals(w.getJSONObject(j).getInt("id"), g.getJSONObject(j).getInt("id"))
          }
        }
        "encrypt" -> {
          val w = want as JSONObject
          val g = got as JSONObject
          assertEquals(w.keySet(), g.keySet())
          assertEquals(w.getString("type"), g.getString("type"), "call $i ($op) type")
          assertEquals(w.getString("peerIdentity"), g.getString("peerIdentity"))
        }
        else -> assertEquals((want as JSONObject).keySet(), (got as JSONObject).keySet(), "call $i ($op)")
      }
    }
    assertEquals(
      setOf(
        "newIdentity", "newSignedPreKey", "newKyberPreKey", "newPreKeys", "encrypt", "preKeyIds", "decrypt", "safetyNumber", "compareScannable",
        "openSealed", "newKeyPair", "hpkeSeal", "hpkeOpen",
      ),
      seen,
    )
  }
}
