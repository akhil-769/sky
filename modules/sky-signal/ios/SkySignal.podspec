# SKY's Signal module for iOS (compiles in CI; app not yet linked or run, ADR-029). See SkySignalModule.swift.
Pod::Spec.new do |s|
  s.name           = 'SkySignal'
  s.version        = '0.1.0'
  s.summary        = 'Signal protocol for SKY via Signal\'s official LibSignalClient'
  s.license        = 'AGPL-3.0-only'
  s.author         = 'SKY'
  s.homepage       = 'https://github.com/akhil-769/sky'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/akhil-769/sky.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  # Resolved from Signal's repository at the pinned tag by app.plugin.js.
  s.dependency 'LibSignalClient', '0.86.7'

  s.source_files = "**/*.{h,m,swift}"
  # LibSignalClient's Swift module imports its C module SignalFfi, whose search path
  # LibSignalClient sets only for its own target; importers need it too.
  signal_ffi = '"$(PODS_ROOT)/LibSignalClient/swift/Sources/SignalFfi"'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule',
    'SWIFT_INCLUDE_PATHS' => "$(inherited) #{signal_ffi}",
    'HEADER_SEARCH_PATHS' => "$(inherited) #{signal_ffi}"
  }
  # The app target imports this module (Expo's generated module provider), so it needs
  # the path as well.
  s.user_target_xcconfig = {
    'SWIFT_INCLUDE_PATHS' => "$(inherited) #{signal_ffi}"
  }
end
