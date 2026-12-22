// C ABI of the Rust MLS core (native/sky-mls/src/lib.rs).
#pragma once
char *sky_mls_call(const char *op, const char *args);
void sky_mls_free(char *s);
