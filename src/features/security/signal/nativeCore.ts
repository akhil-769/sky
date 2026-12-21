/**
 * The app's SignalCore: Signal's official library through the `sky-signal`
 * native module (modules/sky-signal). Null where the module is absent (the web
 * preview, Expo Go): real chats need the installed app there.
 */
import { requireOptionalNativeModule } from 'expo';
import { bridgeCore } from './bridge';
import type { SignalCore } from './core';

type SkySignalModule = { call(op: string, args: string): Promise<string> };

let cached: SignalCore | null | undefined;

export function nativeSignalCore(): SignalCore | null {
  if (cached === undefined) {
    const m = requireOptionalNativeModule<SkySignalModule>('SkySignal');
    cached = m ? bridgeCore((op, args) => m.call(op, args)) : null;
  }
  return cached;
}
