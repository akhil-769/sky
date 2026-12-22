import expo.modules.skymls.SkyMlsNative
import org.json.JSONArray
import org.json.JSONObject
import java.util.Base64
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** The Android JNI binding, driven exactly as the JS adapter drives it. */
class SkyMlsBridgeTest {
  private fun call(op: String, args: JSONObject = JSONObject()): JSONObject = JSONObject(SkyMlsNative.call(op, args.toString()))

  private fun ok(op: String, args: JSONObject = JSONObject()): JSONObject {
    val r = call(op, args)
    assertFalse(r.has("error"), "$op: $r")
    return r
  }

  private val b64 = Base64.getUrlEncoder().withoutPadding()
  private val gid = b64.encodeToString(ByteArray(16) { it.toByte() })
  private val identity = "sky:alice:00000000-0000-4000-8000-000000000001"

  @Test
  fun `the core answers through JNI, keeps state across calls, and refuses bad input with codes`() {
    ok("load", JSONObject()) // a fresh, empty core
    assertEquals(JSONObject.NULL, ok("identity").get("identity"))
    assertEquals("bad_identity", call("init", JSONObject().put("identity", "alice")).getString("error"))
    assertEquals("unknown_op", call("frobnicate").getString("error"))
    // Non-JSON arguments don't crash the process either.
    assertTrue(JSONObject(SkyMlsNative.call("init", "{not json")).has("error"))

    ok("init", JSONObject().put("identity", identity))
    val pk = ok("key_packages", JSONObject().put("count", 2).put("last_resort", true)).getJSONArray("packages")
    assertEquals(3, pk.length())

    val made = ok("create", JSONObject().put("group_id", gid))
    assertEquals(0, made.getInt("epoch"))
    assertEquals(JSONArray(listOf(identity)).toString(), made.getJSONArray("members").toString())
    val msg = ok("encrypt", JSONObject().put("group_id", gid).put("plaintext", b64.encodeToString("héllo ✓".toByteArray())))
    assertTrue(msg.getString("message").length > 40)

    // Save, wipe, load: the identity and the group come back; a key update still works.
    val state = ok("save").getString("state")
    ok("load", JSONObject())
    assertEquals("unknown_group", call("members", JSONObject().put("group_id", gid)).getString("error"))
    assertEquals(identity, ok("load", JSONObject().put("state", state)).getString("identity"))
    assertEquals(0, ok("members", JSONObject().put("group_id", gid)).getInt("epoch"))
    ok("update", JSONObject().put("group_id", gid))
    assertEquals(1, ok("confirm", JSONObject().put("group_id", gid)).getInt("epoch"))
    assertEquals("bad_state", call("load", JSONObject().put("state", "AAAA")).getString("error"))
  }
}
