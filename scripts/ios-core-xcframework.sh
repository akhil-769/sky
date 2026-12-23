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
for target in aarch64-apple-ios aarch64-apple-ios-sim; do
  (cd "$core" && cargo build --release --locked --lib --target "$target")
  dir="$core/target/$target/release"
  printf '_sky_mls_call\n_sky_mls_free\n' > "$dir/exports.txt"
  xcrun ld -r -arch arm64 -all_load "$dir/libsky_mls.a" \
    -exported_symbols_list "$dir/exports.txt" -o "$dir/sky_mls_core.o"
  rm -f "$dir/libsky_mls_core.a"
  xcrun libtool -static -o "$dir/libsky_mls_core.a" "$dir/sky_mls_core.o"
  # Exactly the two C functions may be visible to the app's linker.
  visible=$(xcrun nm -gU "$dir/libsky_mls_core.a" | awk 'NF == 3 {print $3}' | sort -u | tr '\n' ' ')
  if [ "$visible" != "_sky_mls_call _sky_mls_free " ]; then
    echo "unexpected exported symbols in the $target core: $visible" >&2
    exit 1
  fi
  args+=(-library "$dir/libsky_mls_core.a")
done
rm -rf "$out"
xcodebuild -create-xcframework "${args[@]}" -output "$out"
echo "built $out"
