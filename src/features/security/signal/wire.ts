/**
 * What goes inside a relay envelope.
 *
 * Version 2 (sender visible to the relay anyway):
 *   0x02 ‖ sender's Signal device id (u8) ‖ count (u8) ‖ count × entry
 * Version 3 (sealed sender: nothing here names the sender; the recipient finds
 * the sender's certificate inside the sealed ciphertext):
 *   0x03 ‖ count (u8) ‖ count × entry
 * entry = recipient device id (u8) ‖ type (u8: 1 prekey, 2 whisper, 3 sealed)
 *         ‖ length (u32 BE) ‖ ciphertext
 * v2 entries are prekey/whisper; v3 entries are all sealed. Parsing is strict.
 */
import type { OutType } from './core';

export const WIRE_VERSION = 2;
export const WIRE_SEALED = 3;
export type WireEntry = { deviceId: number; type: OutType; body: Uint8Array };
/** `senderDevice` is 0 for a sealed envelope (the certificate says who). */
export type Wire = { senderDevice: number; entries: WireEntry[] };

const TYPES: OutType[] = ['prekey', 'whisper', 'sealed'];

export function encodeEnvelope(w: Wire): Uint8Array {
  if (w.entries.length < 1 || w.entries.length > 127) throw new Error('bad entry count');
  const sealed = w.entries[0]!.type === 'sealed';
  if (w.entries.some((e) => (e.type === 'sealed') !== sealed)) throw new Error('mixed entries');
  const head = sealed ? 2 : 3;
  const size = head + w.entries.reduce((n, e) => n + 6 + e.body.length, 0);
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  if (sealed) { out[0] = WIRE_SEALED; out[1] = w.entries.length; }
  else {
    if (w.senderDevice < 1 || w.senderDevice > 127) throw new Error('bad sender device');
    out[0] = WIRE_VERSION; out[1] = w.senderDevice; out[2] = w.entries.length;
  }
  let o = head;
  for (const e of w.entries) {
    out[o] = e.deviceId; out[o + 1] = TYPES.indexOf(e.type) + 1;
    dv.setUint32(o + 2, e.body.length);
    out.set(e.body, o + 6);
    o += 6 + e.body.length;
  }
  return out;
}

export function decodeEnvelope(b: Uint8Array): Wire | null {
  if (b.length < 2) return null;
  const sealed = b[0] === WIRE_SEALED;
  if (!sealed && b[0] !== WIRE_VERSION) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const head = sealed ? 2 : 3;
  if (b.length < head) return null;
  const senderDevice = sealed ? 0 : b[1]!, n = sealed ? b[1]! : b[2]!;
  if ((!sealed && (senderDevice < 1 || senderDevice > 127)) || n < 1 || n > 127) return null;
  const entries: WireEntry[] = [];
  let o = head;
  for (let i = 0; i < n; i++) {
    if (o + 6 > b.length) return null;
    const deviceId = b[o]!, t = b[o + 1]!, len = dv.getUint32(o + 2);
    const ok = sealed ? t === 3 : t === 1 || t === 2;
    if (deviceId < 1 || deviceId > 127 || !ok || o + 6 + len > b.length) return null;
    entries.push({ deviceId, type: TYPES[t - 1]!, body: b.slice(o + 6, o + 6 + len) });
    o += 6 + len;
  }
  return o === b.length ? { senderDevice, entries } : null;
}
