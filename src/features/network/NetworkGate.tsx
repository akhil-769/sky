import React, { useEffect, useState } from 'react';
import { applySetting, loadSetting } from './networkProtection';

/**
 * Applies Network Protection before anything below it can open a connection.
 * If the saved proxy can't be applied, SKY still starts: with the proxy set
 * natively it fails closed on its own; if this build has no proxy support, the
 * settings screen says so.
 */
export function NetworkGate({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    loadSetting().then(applySetting).catch(() => false).finally(() => setReady(true));
  }, []);
  return ready ? <>{children}</> : null;
}
