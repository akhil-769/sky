/**
 * GIF search through SKY's proxy (server routes/gifs.rs): the provider sees SKY,
 * not you. Results carry opaque signed links; the bytes come through the proxy too.
 */
import { ApiError, request, requestBytes } from '@/net/api';
import { b64url, fromB64url } from '@/lib/b64';

export type GifResult = { id: string; title: string; w: number; h: number; full: string; preview: string };
export const GIF_ATTRIBUTION = 'Powered by GIPHY';
const MAX_GIF_BYTES = 1_800_000;

export async function searchGifs(token: string, q: string, offset = 0): Promise<GifResult[]> {
  const qs = q.trim() ? `?q=${encodeURIComponent(q.trim().slice(0, 50))}&offset=${offset}` : `?offset=${offset}`;
  const r = await request<{ results: GifResult[] }>('GET', `/v1/gifs${qs}`, { token });
  return (r.results ?? []).filter((g) => typeof g.full === 'string' && typeof g.preview === 'string' && g.w > 0 && g.h > 0);
}

/** Only real GIF or WebP bytes are accepted, whatever the server says. */
export function sniffAnimated(b: Uint8Array): 'image/gif' | 'image/webp' | null {
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return null;
}

export async function fetchGif(token: string, link: string): Promise<{ bytes: Uint8Array; mime: 'image/gif' | 'image/webp' }> {
  const bytes = await requestBytes('GET', `/v1/gifs/media?t=${encodeURIComponent(link)}`, token);
  const mime = sniffAnimated(bytes);
  if (!mime || bytes.length > MAX_GIF_BYTES) throw new ApiError(415, 'not_a_gif');
  return { bytes, mime };
}

type CoreCall = (op: string, args?: Record<string, unknown>) => Promise<Record<string, unknown>>;

/**
 * A received GIF or WebP, rewritten by the Rust core (`anim_reencode`: pure-Rust
 * decoders with size, frame and pixel limits) as a fresh GIF, so the platform decoder
 * never sees the sender's bytes (ADR-026). Without the core (web preview, tests) the
 * bytes pass only the type check. Null means refused.
 */
export async function reencodeAnimated(b: Uint8Array, claimed: 'image/gif' | 'image/webp', core: CoreCall | null): Promise<{ bytes: Uint8Array; mime: 'image/gif' | 'image/webp' } | null> {
  if (sniffAnimated(b) !== claimed) return null;
  if (!core) return { bytes: b, mime: claimed };
  try {
    const r = await core('anim_reencode', { data: b64url(b) });
    if (typeof r.data !== 'string') return null;
    const out = fromB64url(r.data);
    return sniffAnimated(out) === 'image/gif' ? { bytes: out, mime: 'image/gif' } : null;
  } catch {
    return null;
  }
}
