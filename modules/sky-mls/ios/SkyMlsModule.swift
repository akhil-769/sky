// SKY's MLS module for iOS: the Rust MLS core (OpenMLS) through its C ABI.
//
// Compiles in CI on macOS against the core built for iOS (SkyMlsCore.xcframework,
// .github/workflows/ios.yml). The app doesn't link yet (ADR-029); never run on a phone. The Android module calls the
// same core and is tested (Rust tests, a JVM test of the JNI bridge, server integration
// tests with the core as real clients). See ADR-023.
//
// Same wire format as Android: `call(op, json)`, JSON back, bytes as base64url.

import ExpoModulesCore
import Foundation

public class SkyMlsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SkyMls")

    AsyncFunction("call") { (op: String, args: String) -> String in
      guard let out = sky_mls_call(op, args) else { return "{\"error\":\"internal\"}" }
      defer { sky_mls_free(out) }
      return String(cString: out)
    }
  }
}
