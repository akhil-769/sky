//! What the server reads from MLS messages it can't decrypt: never a panic.
#![no_main]
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    let _ = sky_mls::inspect_key_package(data);
    let _ = sky_mls::inspect_handshake(data);
    let _ = sky_mls::inspect_application(data);
});
