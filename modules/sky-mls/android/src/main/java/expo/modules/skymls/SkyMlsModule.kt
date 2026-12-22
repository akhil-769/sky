/*
 * Expo bridge for the MLS core (ADR-023). One entry point, `call(op, json)`, JSON in and
 * out with bytes as base64url, so the JS adapter is the same on Android and iOS. The
 * core is serialised behind one lock in Rust; calls run off the JS thread. Nothing here
 * logs, and errors are short codes that never contain key material.
 */
package expo.modules.skymls

import io.github.expo.modules.v2.ExpoModule
import io.github.expo.modules.v2.JS
import io.github.expo.modules.v2.Module
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@ExpoModule("SkyMls")
class SkyMlsModule : Module() {
  @JS
  suspend fun call(op: String, args: String): String =
    withContext(Dispatchers.Default) { SkyMlsNative.call(op, args) }
}
