/*
 * The JNI binding to the Rust MLS core (native/sky-mls). Kept free of Android and Expo
 * classes so the desktop JVM harness (../../../../../../../jvm) tests this exact class
 * against a host build of the same library.
 */
package expo.modules.skymls

object SkyMlsNative {
  init {
    System.loadLibrary("sky_mls")
  }

  /** One MLS operation, JSON in and out; errors come back as {"error": code}. */
  @JvmStatic external fun call(op: String, args: String): String
}
