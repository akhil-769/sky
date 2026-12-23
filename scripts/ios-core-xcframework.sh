#!/usr/bin/env bash
# Builds SkyMlsCore.xcframework (the Rust MLS core for iOS devices and the Apple-silicon
# simulator) for modules/sky-mls. macOS only.
#
# The core is a Rust static library, and so is Signal's libsignal_ffi.a. Both define the
# Rust runtime's unmangled symbols (rust_eh_personality, …), and the iOS linker refuses
# the duplicates. So each slice is first merged into one relocatable object that exports
# only the C ABI (sky_mls_call, sky_mls_free); everything else becomes private to it.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
core="$root/native/sky-mls"
out="$root/modules/sky-mls/ios/SkyMlsCore.xcframework"
args=()
# The pods' minimum (SkyMls.podspec); the Rust objects are built for the same one.
min_ios=16.4
export IPHONEOS_DEPLOYMENT_TARGET="$min_ios"
sdk_version=$(xcrun --sdk iphoneos --show-sdk-version)
for target in aarch64-apple-ios aarch64-apple-ios-sim; do
  case "$target" in
    *-sim) platform=ios-simulator ;;
    *) platform=ios ;;
  esac
  (cd "$core" && cargo build --release --locked --lib --target "$target")
  dir="$core/target/$target/release"
  printf '_sky_mls_call\n_sky_mls_free\n' > "$dir/exports.txt"
  # Xcode 26's linker needs the platform even for a relocatable (-r) link.
  xcrun ld -r -arch arm64 -platform_version "$platform" "$min_ios" "$sdk_version" -all_load "$dir/libsky_mls.a" \
    -exported_symbols_list "$dir/exports.txt" -o "$dir/sky_mls_core.o"
  # Rust's prebuilt runtime pieces carry embedded LLVM bitcode from a newer LLVM than
  # Xcode's, which Apple's tools can't read. Nothing needs it (no bitcode builds): drop it.
  if xcrun -f bitcode_strip >/dev/null 2>&1; then
    xcrun bitcode_strip -r "$dir/sky_mls_core.o" -o "$dir/sky_mls_core.stripped.o"
    mv "$dir/sky_mls_core.stripped.o" "$dir/sky_mls_core.o"
  fi
  rm -f "$dir/libsky_mls_core.a"
  xcrun libtool -static -o "$dir/libsky_mls_core.a" "$dir/sky_mls_core.o"
  # Exactly the two C functions may be visible to the app's linker.
  visible=$(xcrun nm --no-llvm-bc -gU "$dir/libsky_mls_core.a" | awk 'NF == 3 {print $3}' | sort -u | tr '\n' ' ')
  if [ "$visible" != "_sky_mls_call _sky_mls_free " ]; then
    echo "unexpected exported symbols in the $target core: $visible" >&2
    exit 1
  fi
  args+=(-library "$dir/libsky_mls_core.a")
done
rm -rf "$out"
xcodebuild -create-xcframework "${args[@]}" -output "$out"
echo "built $out"
