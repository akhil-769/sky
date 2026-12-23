# Verification matrix (spec §33)

Each requirement of the spec's testing section, the tests that verify it, and what is
still unverified. **Automated** means it runs in CI on every push. **Partial** means the
logic or configuration is tested but the behaviour on a real phone isn't. **Device**
means it can only be verified on physical phones (see `DEVICE_TEST_PLAN.md`).

Test locations: server `server/tests/api.rs`; app `__tests__/*.test.ts`; cores
`native/sky-mls/tests`, `native/sky-kt/tests`; Signal native module CI job.

## Automated tests for (§33 list)

| Area | Status | Tests |
|---|---|---|
| Registration | Automated | `register_availability_and_me`, `registration_rejects_forgery_and_replay`, `registration_is_limited_per_ip_but_allows_a_shared_network`, `registration_is_also_limited_per_network_range` |
| Identity | Automated | `identity.test.ts` (RFC 8032 vector, fingerprints, proofs), `auth_is_required_and_garbage_is_refused` |
| QR | Automated | `qr_tokens_request_and_rotate`; `identity.test.ts` (links); `parsers.property.test.ts` |
| Pairing expiry | Automated | `pairing_codes_connect_once_and_throttle_guessing` |
| Approval (requests) | Automated | `requests_accept_reject_and_mutual` |
| Delivery | Automated | `relay_delivers_live_then_forgets_on_ack`, `sends_must_name_the_recipients_live_devices`, `signalRelay.it.test.ts` |
| Encryption / decryption | Automated | `signal.test.ts`, `signalInterop.test.ts`, `signalManager.test.ts`, Signal native CI job, `sky-mls` flows |
| Expiry | Automated | `expired_envelopes_are_never_delivered_and_are_purged`, `persist.test.ts`, `sealedSpace.test.ts` (expired locked messages) |
| Media access | Automated | `encrypted_blobs_reach_only_the_two_parties`, `the_sender_can_take_media_back_and_nobody_else_can` |
| View counts | Automated | `view_limits_are_counted_by_the_server_and_the_last_view_deletes`, `used_up_blobs_whose_ticket_was_never_redeemed_are_swept` |
| Listen-once | Automated | Voice notes use the same server view count (`views: 1` only, `messaging.test.ts` refuses others) |
| Chat lock | Automated | `lockKeys.test.ts`, `lockState.test.ts`, `sealedSpace.test.ts` |
| Decoy PIN | Automated | `lockKeys.test.ts` (decoy keys unrelated), `lockState.test.ts` (decoy view holds no real data) |
| Ghost Mode, read receipts | Automated | `ghost_mode_receipts_and_typing_need_both_sides` |
| Reciprocal visibility | Automated | `active_status_only_for_close_circle_and_only_while_connected`, `directory_hides_undiscoverable_and_blocked` |
| Session revocation | Automated | `refresh_rotates_and_reuse_revokes_session`, `signing_out_revokes_the_device`, `recovery_closes_the_old_phones_socket`, `operators_can_sign_an_account_out_everywhere` |
| Multi-device | Automated | `linked_devices_share_the_identity_and_each_get_every_message`, `at_most_five_devices`, `linking.test.ts` |
| Transfer | Automated | `linking_needs_the_existing_device_and_the_qr_key`; `persist.test.ts` (transfer keeps only unexpired messages) |
| Vault | Automated | `sealedSpace.test.ts`, `lockState.test.ts` |
| File expiry | Automated | `attachments_up_to_16_mib_within_a_per_account_quota`, `expired_envelopes_…`; `files.test.ts` (types, names, open-once) |
| Group membership | Automated | `groups_run_real_mls_and_removed_members_lose_access_immediately`, `group_reads_need_membership_not_elevation`, `groups.test.ts` |
| Vibe consent and cooldowns | Automated | `vibes_need_mutual_consent_and_respect_cooldowns_and_blocks` |
| Auto-delete | Automated | `auto_delete_after_inactivity_is_opt_in_private_and_enforced` |
| Access control | Automated | `row_level_security_is_a_real_second_layer`, `rls_keeps_envelopes_from_their_own_sender`, `group_reads_need_membership_not_elevation`, the DAST suite (`dast.rs`) |

## Verify that (§33 list)

| Requirement | Status | How |
|---|---|---|
| The backend cannot decrypt messages | Automated | The server stores only ciphertext (`relay_…`, `rls_…`); no message key ever reaches it (Signal/MLS run on the phone). The server has no decryption code path for message bodies. |
| Expired messages can't be retrieved or transferred | Automated | `expired_envelopes_are_never_delivered_and_are_purged`; `persist.test.ts` (transfer snapshot drops expired) |
| Changing object IDs never returns other users' data | Automated | `encrypted_blobs_…`, `row_level_security_…`, `group_reads_…`, DAST ID-swapping sweep |
| QR codes and invites can be revoked | Automated | `qr_tokens_request_and_rotate`, `group_links_expire_can_be_revoked_need_approval_and_respect_blocks` |
| Pairing codes can't be brute-forced | Automated | `pairing_codes_connect_once_and_throttle_guessing` |
| Keys and secrets never appear in logs | Automated | `logs_never_contain_secrets` (every log level captured during real flows); semgrep rule `sky-no-secret-fields-in-logs`; app: `sky-no-console` |
| … in the app bundle | Automated | `scripts/scan-bundle.mjs` on the production export (CI App job) |
| … or git history | Automated | gitleaks over full history (CI Security job) |
| Push payloads and previews contain no private content | Automated | `message_wake_pushes_are_encrypted_content_free_and_coalesced`, `apns_vibe_alert_is_generic_…`, `pushPayload.test.ts`, `pushHandler.test.ts` |
| No presence data is exposed by any API | Automated | `no_api_exposes_presence` (every peer-reachable endpoint), `register_availability_and_me` |
| Removed group members and devices lose access immediately | Automated | `groups_run_real_mls_…`, `revoked_devices_lose_group_access_and_new_devices_join`, `revoking_a_device_needs_a_fresh_signature_and_cuts_it_off` |
| Server key substitution is detected | Automated | KT: `kt.test.ts`, `native/sky-kt/tests`, `key_transparency_lookups_…`, `key_changes_and_deletion_stay_in_the_log`; safety numbers in `signalManager.test.ts`; split views between contacts: gossip in `kt.test.ts`, `ktGossipWire.test.ts`, `native/sky-mls/tests/kt.rs` (`kt_head`) |
| No hidden devices in groups (ghost members) | Automated | Device keys logged and checked: `native/sky-kt/tests/verify.rs`, `native/sky-mls/tests/flows.rs`, `mls_device_keys_are_logged_and_follow_linking_removal_and_deletion`, `kt.test.ts`, `groups.test.ts` (ADR-030); roster adds flagged: `groups.test.ts` |
| The server can't add people to groups by itself | Automated | `approvals.ts` checks and engine behaviour in `groups.test.ts` (signed approvals, link proofs, replay after removal, renewal, approve-and-add), `membership_approvals_are_signed_…` in `native/sky-mls/tests/flows.rs`, `signed_membership_approvals_are_kept_for_admins_only` (ADR-031) |
| Admin roles, removals and link revocations don't depend on the server | Automated | `groups.test.ts` › group state on the phones (ADR-032) |
| Sent images contain no EXIF/GPS | Automated | `jpegClean.test.ts`. Received photos, GIFs and WebP are re-encoded by the Rust core (`native/sky-mls/tests/jpeg.rs`, `anim.rs`, `reencode.test.ts`, ADR-026) |
| App data is excluded from backups | Automated (Android) / CI-compiled (iOS) | Android `allowBackup=false` (`releaseInvariants.test.ts`, APK check). iOS: keys are `WHEN_UNLOCKED_THIS_DEVICE_ONLY`, and the database directory is excluded from iCloud and Finder backups when it opens (`modules/sky-device`; its Swift compiles in the iOS CI job, but the iOS app doesn't link yet and it hasn't been checked on a phone). |
| Certificate pinning rejects intercepted connections | Partial | Config tested (`certPinning.test.ts`, `releaseInvariants.test.ts`); rejection on the wire is a device test (D-3) |
| Refresh token reuse revokes the session | Automated | `refresh_rotates_and_reuse_revokes_session` |
| PIN brute force triggers escalating lockouts | Automated | `lockKeys.test.ts` (app PIN), `recovery_with_registration_lock_and_backoff`, `strangers_cannot_lock_the_owner_out_of_recovery` |
| Camera/mic never before user action; works with all permissions denied | Partial | `releaseInvariants.test.ts` (prompts only from the seven screens, never in effects, the recorder mounts only after SKY's explanation). On-device check: D-5 |
| Avatar selfies are never uploaded or kept | Partial | `selfieAssist.test.ts` (in-memory colour reading only); no upload path exists. On-device file check: D-6 |
| Duo stickers and Vibes blocked without mutual consent | Automated | `prefs.test.ts` (duo rule, used on send and receive), `vibes_need_mutual_consent_…` |
| Decoy PIN never reveals real data | Automated | `lockKeys.test.ts`, `lockState.test.ts` |
| Tor/proxy mode doesn't leak traffic | Partial | `networkProtection.test.ts`, `pushHandler.test.ts` (no confirmation around the proxy). Traffic capture on a phone: D-7 |
| Unsigned OTA updates are rejected | Automated | OTA is off and `expo-updates` isn't installed, so no update channel exists (`releaseInvariants.test.ts`) |
| Modified builds are flagged | Not done | Play Integrity / App Attest need a Google Cloud project and Apple account; tracked gap |
| Fuzzed malformed input never crashes | Automated | `parsers.property.test.ts`, `reencode.test.ts`, `native/*/tests/properties.rs`, server property tests (randomised property tests), plus coverage-guided cargo-fuzz in CI for the Rust cores: images, every core op, MLS inspectors and KT proofs (`native/*/fuzz`) |

## Also required (§33)

| Requirement | Status |
|---|---|
| SAST in CI | Automated: semgrep (SKY's rules with fixtures, community rulesets), clippy, eslint |
| DAST in CI | Automated: `server/tests/dast.rs` (API Top 10 sweep against a live server). See Phase 11 notes |
| MobSF / MASTG testing | Partial: MASVS L2 checklist and MobSF baseline (`MASVS.md`); MobSF static scan of every release APK in CI, failing on untriaged high findings. Dynamic MASTG tests need phones (`DEVICE_TEST_PLAN.md`) |
| Penetration testing | Not done: scope and rules of engagement ready (`PENTEST_SCOPE.md`) |
| Independent crypto audit before launch | Not done: audit brief ready (`AUDIT_BRIEF.md`) |
| Bug bounty after launch | Not done: policy ready (`BUG_BOUNTY.md`) |
