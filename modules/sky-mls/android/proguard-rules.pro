# Release builds (R8): the Rust core looks up this class and method by name over JNI
# (Java_expo_modules_skymls_SkyMlsNative_call), so they must keep their names.
-keep class expo.modules.skymls.SkyMlsNative { *; }
-keepclasseswithmembernames class * { native <methods>; }
