# SKY's device module for iOS: integrity signals and iCloud backup exclusion (ADR-027).
Pod::Spec.new do |s|
  s.name           = 'SkyDevice'
  s.version        = '0.1.0'
  s.summary        = 'Device integrity signals and backup exclusion for SKY'
  s.license        = 'AGPL-3.0-only'
  s.author         = 'SKY'
  s.homepage       = 'https://github.com/akhil-769/sky'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/akhil-769/sky.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
