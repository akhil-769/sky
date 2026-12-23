# SKY's Signal module for iOS (compiled in CI; not yet run on a phone). See SkySignalModule.swift.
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
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
