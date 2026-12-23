# Release builds (R8): libsignal's native library calls back into its Java classes by
# name (exceptions, handles, callbacks), so they keep their names and members.
-keep class org.signal.libsignal.** { *; }
-keepclasseswithmembernames class * { native <methods>; }
-dontwarn org.signal.libsignal.**
