/*
 * Device integrity signals (ADR-027). These are heuristics: they spot common root and
 * hooking setups, a determined attacker hides from all of them, and SKY never blocks on
 * them. They exist to warn an honest user that other apps on this phone may be able to
 * read SKY's data while it's unlocked. No permissions are needed (no package queries).
 */
package expo.modules.skydevice

import android.os.Build
import io.github.expo.modules.v2.ExpoModule
import io.github.expo.modules.v2.JS
import io.github.expo.modules.v2.Module
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@ExpoModule("SkyDevice")
class SkyDeviceModule : Module() {
  /** Signal names found on this phone; empty means none of the checks fired. */
  @JS
  suspend fun integritySignals(): List<String> = withContext(Dispatchers.IO) { IntegrityChecks.run() }

  /** Android: nothing to do, since allowBackup=false keeps all app data out of backups. */
  @JS
  fun excludeFromBackup(path: String): Boolean = true
}

internal object IntegrityChecks {
  private val suPaths = listOf(
    "/system/bin/su", "/system/xbin/su", "/sbin/su", "/system/sbin/su", "/vendor/bin/su",
    "/su/bin/su", "/data/local/su", "/data/local/bin/su", "/data/local/xbin/su",
  )
  private val magiskPaths = listOf("/sbin/.magisk", "/data/adb/magisk", "/data/adb/modules", "/cache/.disable_magisk")

  fun run(): List<String> {
    val found = mutableListOf<String>()
    if (suPaths.any { File(it).exists() }) found += "su_binary"
    if (magiskPaths.any { File(it).exists() }) found += "magisk"
    if (Build.TAGS?.contains("test-keys") == true) found += "test_keys"
    if (Build.TYPE == "userdebug" || Build.TYPE == "eng") found += "debug_build"
    if (hooked()) found += "hooking_framework"
    return found
  }

  /** Frida, Xposed/LSPosed or Substrate mapped into this process. */
  private fun hooked(): Boolean = try {
    File("/proc/self/maps").useLines { lines ->
      lines.any { l -> listOf("frida", "gadget", "xposed", "lsposed", "substrate").any { l.contains(it, ignoreCase = true) } }
    }
  } catch (_: Exception) {
    false
  }
}
