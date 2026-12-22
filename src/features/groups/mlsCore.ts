/**
 * The app's MLS core: the Rust core (native/sky-mls, OpenMLS) through the `sky-mls`
 * native module. Null where the module is absent (web preview, Expo Go).
 */
import { requireOptionalNativeModule } from 'expo';

/** One MLS operation. Rejects with MlsError on a core error code. */
export type MlsCall = (op: string, args?: Record<string, unknown>) => Promise<Record<string, unknown>>;

export class MlsError extends Error {
  constructor(readonly code: string) {
    super(`mls: ${code}`);
  }
}

type SkyMlsModule = { call(op: string, args: string): Promise<string> };

export function bridgeMls(raw: (op: string, args: string) => Promise<string>): MlsCall {
  return async (op, args = {}) => {
    const r = JSON.parse(await raw(op, JSON.stringify(args))) as Record<string, unknown>;
    if (typeof r.error === 'string') throw new MlsError(r.error);
    return r;
  };
}

let cached: MlsCall | null | undefined;

export function nativeMls(): MlsCall | null {
  if (cached === undefined) {
    const m = requireOptionalNativeModule<SkyMlsModule>('SkyMls');
    cached = m ? bridgeMls((op, args) => m.call(op, args)) : null;
  }
  return cached;
}
