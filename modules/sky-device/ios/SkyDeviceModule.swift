// Device integrity signals and iCloud backup exclusion (ADR-027).
//
// The jailbreak checks are heuristics: they spot common setups (including rootless
// jailbreaks under /var/jb), a determined attacker hides from all of them, and SKY never
// blocks on them. They only warn an honest user. In the simulator they report nothing.

import ExpoModulesCore
import Foundation
import MachO

public class SkyDeviceModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SkyDevice")

    AsyncFunction("integritySignals") { () -> [String] in
      IntegrityChecks.run()
    }

    /// Marks a file or directory as excluded from iCloud and Finder backups. SKY's
    /// SQLCipher database is encrypted with a key that never leaves this device, so a
    /// backup copy couldn't be opened anyway; excluding it keeps it off Apple's servers.
    AsyncFunction("excludeFromBackup") { (path: String) -> Bool in
      var url = URL(fileURLWithPath: path)
      guard FileManager.default.fileExists(atPath: path) else { return false }
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try url.setResourceValues(values)
      return (try url.resourceValues(forKeys: [.isExcludedFromBackupKey])).isExcludedFromBackup == true
    }
  }
}

enum IntegrityChecks {
  static let paths = [
    "/Applications/Cydia.app", "/Applications/Sileo.app", "/Applications/Zebra.app",
    "/Library/MobileSubstrate/MobileSubstrate.dylib", "/usr/sbin/sshd", "/etc/apt",
    "/private/var/lib/apt", "/var/jb", "/var/binpack", "/usr/lib/libjailbreak.dylib",
  ]
  static let hookLibraries = ["mobilesubstrate", "libhooker", "substitute", "frida", "cycript", "ellekit"]

  static func run() -> [String] {
    #if targetEnvironment(simulator)
      return []
    #else
      var found: [String] = []
      if paths.contains(where: { FileManager.default.fileExists(atPath: $0) }) { found.append("jailbreak_files") }
      if canWriteOutsideSandbox() { found.append("sandbox_escape") }
      if hooked() { found.append("hooking_framework") }
      return found
    #endif
  }

  private static func canWriteOutsideSandbox() -> Bool {
    let probe = "/private/sky-jb-probe-\(UUID().uuidString)"
    do {
      try "x".write(toFile: probe, atomically: false, encoding: .utf8)
      try? FileManager.default.removeItem(atPath: probe)
      return true
    } catch {
      return false
    }
  }

  private static func hooked() -> Bool {
    for i in 0..<_dyld_image_count() {
      guard let name = _dyld_get_image_name(i) else { continue }
      let lower = String(cString: name).lowercased()
      if hookLibraries.contains(where: { lower.contains($0) }) { return true }
    }
    return false
  }
}
