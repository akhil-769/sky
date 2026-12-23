# SKY's MLS module for iOS (compiles in CI; not yet linked or run, see ADR-023).
# Needs SkyMlsCore.xcframework first: scripts/ios-core-xcframework.sh (macOS) builds the
# Rust core for devices and the simulator, exporting only its C ABI.
Pod::Spec.new do |s|
  s.name           = 'SkyMls'
  s.version        = '0.1.0'
  s.summary        = 'MLS (RFC 9420) group encryption for SKY via OpenMLS'
  s.license        = 'AGPL-3.0-only'
  s.author         = 'SKY'
  s.homepage       = 'https://github.com/akhil-769/sky'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/akhil-769/sky.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.vendored_frameworks = 'SkyMlsCore.xcframework'
  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
