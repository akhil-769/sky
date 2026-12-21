/**
 * What goes inside a relay envelope (version 2, Signal):
 *   0x02 ‖ sender's Signal device id (u8) ‖ count (u8) ‖ count × entry
 *   entry = recipient device id (u8) ‖ type (u8: 1 prekey, 2 whisper) ‖ length (u32 BE) ‖ ciphertext
 * One envelope carries one ciphertext per recipient device. Parsing is strict.
 */
import type { CipherType } from './core';

export const WIRE_VERSION = 2;
export type WireEntry = { deviceId: number; type: CipherType; body: Uint8Array };
export type Wire = { senderDevice: number; entries: WireEntry[] };

export function encodeEnvelope(w: Wire): Uint8Array {
  if (w.entries.length < 1 || w.entries.length > 127) throw new Error('bad entry count');
  const size = 3 + w.entries.reduce((n, e) => n + 6 + e.body.length, 0);
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  out[0] = WIRE_VERSION; out[1] = w.senderDevice; out[2] = w.entries.length;
  let o = 3;
  for (const e of w.entries) {
    out[o] = e.deviceId; out[o + 1] = e.type === 'prekey' ? 1 : 2;
    dv.setUint32(o + 2, e.body.length);
    out.set(e.body, o + 6);
    o += 6 + e.body.length;
  }
  return out;
}

export function decodeEnvelope(b: Uint8Array): Wire | null {
  if (b.length < 3 || b[0] !== WIRE_VERSION) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const senderDevice = b[1]!, n = b[2]!;
  if (senderDevice < 1 || senderDevice > 127 || n < 1 || n > 127) return null;
  const entries: WireEntry[] = [];
  let o = 3;
  for (let i = 0; i < n; i++) {
    if (o + 6 > b.length) return null;
    const deviceId = b[o]!, t = b[o + 1]!, len = dv.getUint32(o + 2);
    if (deviceId < 1 || deviceId > 127 || (t !== 1 && t !== 2) || o + 6 + len > b.length) return null;
    entries.push({ deviceId, type: t === 1 ? 'prekey' : 'whisper', body: b.slice(o + 6, o + 6 + len) });
    o += 6 + len;
  }
  return o === b.length ? { senderDevice, entries } : null;
}
