# Device test plan (Phase 11)

Tests that need real phones, so they can't run in CI. Each has an ID referenced from
`VERIFICATION.md` and `PERFORMANCE.md`. Run them on a release build: the CI Android job's
`dist` artifact, signed if the keystore secrets are set, or `npx expo run:android
--variant release`. Record results in the table at the end. A test passes only when every
check passes.

**Devices.** At minimum:
- one current Pixel (Android 15/16), with and without root (Magisk) for D-1 and D-9;
- one older mid-range Android (8 GB RAM or less, Android 12);
- one current iPhone and one older iPhone (iOS 17), once the iOS build exists.

**Tools.** adb, mitmproxy 11, Frida 17 with objection, drozer 3, Wireshark/tcpdump on a
hotspot, Android Studio profiler, Xcode Instruments.

---

## D-1: App sandbox and storage at rest (MASVS-STORAGE-1/2)
1. Install, register, exchange 50 messages, a photo, a file and a voice note, and lock a
   chat.
2. Rooted device: `adb shell su -c 'ls -laR /data/data/app.sky.messenger'`.
3. Pull the app's directory and check:
   - [ ] the database files don't open with `sqlite3` ("file is not a database");
   - [ ] `strings` over every file shows no message text, username of a contact, or key
     material (search for a message you sent with a distinctive word);
   - [ ] shared_prefs/AsyncStorage holds nothing beyond non-secret UI flags;
   - [ ] no files in external storage (`/sdcard/Android/data/app.sky.messenger`) except
     ones you exported yourself;
   - [ ] `adb backup` produces an empty archive (allowBackup=false).
4. iOS: inspect an unencrypted Finder/iTunes backup:
   - [ ] no Keychain items;
   - [ ] note whether the encrypted database is present (known gap, MASVS.md).

## D-2: Screenshot and recents protection
Code: `src/features/media/screen.ts`.
- [ ] Android: screenshots, screen recording and the recents thumbnail are blocked
  (FLAG_SECURE) on the lock screen, in locked chats, the Vault, protected chats and
  view-limited media.
- [ ] iOS: the app-switcher snapshot is blurred. In chats and media, a screenshot
  notifies the other person. Android 14+ also detects screenshots, where they aren't
  blocked.

## D-3: Certificate pinning rejects interception (MASVS-NETWORK-2)
1. Install the mitmproxy CA as a **user** CA. On a rooted test device, also as a
   **system** CA.
2. Route the phone through mitmproxy. Open SKY, sign in, and send a message.
3. Check:
   - [ ] every request to the SKY API fails (TLS error in mitmproxy, "Can't connect" in
     the app);
   - [ ] no request reaches the server (check its log);
   - [ ] no plaintext HTTP at all in Wireshark.
4. Swap the server certificate for one from a different key, without updating the pins:
   - [ ] the app refuses it.
5. Rotate to the backup pin's key:
   - [ ] the app connects.

## D-4: Exported components and IPC (drozer)
- [ ] `run app.package.attacksurface app.sky.messenger`: only the launcher activity, and
  receivers/services protected by system permissions (matches `scripts/check-apk.sh`).
- [ ] `run app.provider.finduri` and `run scanner.provider.injection` find nothing.
- [ ] Deep links (`sky://`) with garbage, overlong and script payloads never crash the
  app or skip the lock screen.

## D-5: Permissions denied (MASVS-PLATFORM-1)
1. Fresh install:
   - [ ] no permission prompt appears during onboarding, registration or the first chat.
2. Deny every permission when asked (camera, microphone, photos, notifications). Then:
   - [ ] messaging, groups, settings and the lock keep working;
   - [ ] each feature that needs a permission shows SKY's explanation first, and after a
     permanent denial a "turned off" sheet with a Settings button.
3. Check the system privacy indicator (green dot):
   - [ ] camera and mic indicators appear only while you're recording or using the camera;
   - [ ] the indicator is never on in the background (record 10 minutes of normal use with
     `adb shell dumpsys media.audio_flinger`, and the iOS privacy report).

## D-6: Avatar selfies are never stored
1. Use selfie assist to build an avatar three times.
2. Search for image files changed during the test:
   - [ ] none under the app's directory, cache or external storage (`find /data/data/app.sky.messenger
     /sdcard -newer <marker> -type f`);
   - [ ] none in the gallery.
3. Network capture during the test:
   - [ ] no upload larger than a normal API call.

## D-7: Network Protection (Tor via Orbot) leaks nothing
1. Install Orbot and turn on Network Protection in SKY.
2. Capture on the hotspot (tcpdump) for 15 minutes: messages, a photo, a GIF search, a
   push wake-up and a VIBE.
3. Check:
   - [ ] every SKY packet goes to Orbot (localhost) or Tor guard relays;
   - [ ] nothing goes to the SKY server's IP, the GIF provider, or DNS for SKY domains;
   - [ ] with Orbot stopped, SKY can't connect and sends nothing directly: the native
     process-wide proxy fails closed (`SkySignalModule.kt`).
4. Push providers: FCM/APNs traffic is from the OS, outside SKY's control (PRIVACY.md).

## D-8: Biometrics and the app lock
- [ ] Biometric unlock works; a new fingerprint or face enrolled in system settings
  invalidates it, and SKY asks for the PIN.
- [ ] Ten wrong PINs trigger the documented lockout delays, and those survive a reboot.
- [ ] The decoy PIN opens the decoy space with no trace of the real chats: chat list,
  search, notifications, recents, storage size shown in Settings.
- [ ] Auto-lock fires after the chosen time in the background and on screen-off.

## D-9: Runtime tampering (Frida/objection) (MASVS-RESILIENCE)
This records what an attacker with a rooted phone *can* do. SKY doesn't claim to stop it.
- [ ] `objection explore` → `android sslpinning disable`: note whether pinning is
  bypassed. It is expected to be; pinning protects users on honest phones.
- [ ] `android root disable`: SKY has no root detection yet (gap, MASVS.md).
- [ ] Hook the lock screen's PIN check, and confirm the database still can't be read
  without the real PIN: the key is derived from the PIN, not just gated by it.
- [ ] Hook `SkyMlsNative.call` and `SignalDispatch`. Write down the information an
  attacker gets (plaintext on a compromised phone is out of scope by design).

## D-10: Photo re-encoding speed on phones
- [ ] Receive 20 photos at 2048 × 1536 in a row on the older Android. Time from tap to
  display in a release build (logcat timestamps). Target: under 400 ms each, with no
  visible UI stall.

## D-11: Start-up, scrolling and memory
- [ ] Cold start to chat list: under 2 s on the current Pixel and under 3.5 s on the older
  device (Android Studio profiler, release build).
- [ ] Scrolling a chat with 5,000 messages and 200 photos stays at 60 fps on the current
  Pixel and drops no more than 5 % of frames on the older device (`adb shell dumpsys
  gfxinfo`).
- [ ] Memory stays under 300 MB after 10 minutes of scrolling; no growth after leaving and
  re-entering the chat ten times.

## D-12: Push and background delivery
- [ ] With the app killed, a message wakes the phone and shows "New message" with no
  name or text, within 10 s at the 95th percentile over 50 messages (Wi-Fi and LTE).
- [ ] Doze mode for one hour: messages arrive at the next maintenance window.
- [ ] One hour idle in the background: battery drain under 1 % (Battery Historian).

## D-13: Accessibility and large text
- [ ] TalkBack and VoiceOver read every control on the main screens.
- [ ] Font size at 200 %: nothing is clipped on the chat list, chat, settings or lock.

## D-14: Phase 12 additions
- [ ] Rooted Android with Magisk (DenyList off): the privacy dashboard shows the
  integrity warning naming Magisk and su. With Frida attached: "Something is hooked
  into SKY". A stock phone shows nothing.
- [ ] Jailbroken iPhone (rootless, `/var/jb`): the warning shows. A stock iPhone shows
  nothing.
- [ ] iPhone: after first launch, the SQLite directory has `isExcludedFromBackup` set
  (check with a device backup: the database isn't in it).
- [ ] Two phones on one test server: tamper with one phone's KT state so it holds a
  different root for the current epoch. After the daily gossip (or a forced check),
  one of them shows a split alert with both heads.
- [ ] Auto-delete set to 30 days, deadline moved to 6 days away on the server: one
  reminder notification within the hour, none after; opening SKY moves the deadline.
- [ ] Report from a 1:1 chat and from a connection request; the row in `reports` has
  only the picked messages.

---

## Results

| ID | Device / OS | Build | Date | Result | Notes |
|---|---|---|---|---|---|
| D-1 | | | | Not run | |
| D-2 | | | | Not run | |
| D-3 | | | | Not run | |
| D-4 | | | | Not run | |
| D-5 | | | | Not run | |
| D-6 | | | | Not run | |
| D-7 | | | | Not run | |
| D-8 | | | | Not run | |
| D-9 | | | | Not run | |
| D-10 | | | | Not run | |
| D-11 | | | | Not run | |
| D-12 | | | | Not run | |
| D-13 | | | | Not run | |
| D-14 | | | | Not run | |

## D-15: Incognito keyboard (ADR-033)
1. With Gboard, open a chat and type a made-up word several times; send it.
2. Open another app's text field and type the start of the word.
3. **Pass:** Gboard shows its incognito look in SKY's fields, and never suggests the word
   outside SKY. Repeat in the PIN and recovery-key fields.


## D-16: Group media and video (ADR-034)
1. In a group of three phones, send a photo, a voice note, a file and a video from one.
2. **Pass:** the other two can open each. Remove one member; they can't open anything
   new or old from the server any more.
3. Send a "watch once" video. Each other member can play it exactly once.
4. Record a video with location on, send it, and save the received copy with a debug
   build. **Pass:** `ffprobe` shows no location, make, model or creation time.
5. Close the player mid-play and kill SKY. **Pass:** nothing is left in SKY's cache
   folder (`sky-video`) after the next start.

## D-17: Group receipts, typing and recovery (ADR-035)
1. In a group of three, turn on "Share read receipts and typing" on two phones only.
2. **Pass:** those two see each other's "typing…" and "read by"; the third sees neither,
   and its reads never show up.
3. On one phone, clear SKY's group state with a debug build (or restore an old backup of
   the app's database). Wait two minutes with SKY open.
4. **Pass:** the chat says it asked to be added back; after an admin's phone syncs, new
   messages arrive and can be sent again.
