/*
 * Expo bridge for the Android SignalCore. One entry point, `call(op, json)`:
 * byte arrays travel as base64 inside JSON, so the JS adapter (../../../../../../../index.ts)
 * is identical on Android and iOS and the bridge has no per-type conversions to
 * get wrong. The work runs off the JS thread. No key material is logged.
 */
package expo.modules.skysignal

import android.util.Base64
import app.sky.signal.SignalDispatch
import expo.modules.core.errors.CodedException
import io.github.expo.modules.v2.ExpoModule
import io.github.expo.modules.v2.JS
import io.github.expo.modules.v2.Module
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

class SignalOperationException(op: String, cause: Throwable) :
  // Only the exception's class name crosses to JS: messages could quote key data.
  CodedException("signal $op failed: ${cause.javaClass.simpleName}")

private val dispatcher = SignalDispatch(
  { Base64.decode(it, Base64.NO_WRAP) },
  { Base64.encodeToString(it, Base64.NO_WRAP) },
)

@ExpoModule("SkySignal")
class SkySignalModule : Module() {
  @JS
  suspend fun call(op: String, args: String): String = withContext(Dispatchers.Default) {
    try {
      dispatcher.dispatch(op, JSONObject(args)).toString()
    } catch (e: Exception) {
      throw SignalOperationException(op, e)
    }
  }
}
