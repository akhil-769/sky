import { APP_VERSION } from '@/lib/version';
import { request, setUpgradeListener, ApiError } from '@/net/api';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const appJson = require('../app.json') as { expo: { version: string } };

describe('app version', () => {
  it('matches app.json', () => {
    expect(APP_VERSION).toBe(appJson.expo.version);
  });

  it('is sent with every request, and a 426 opens the update screen', async () => {
    const seen: (Record<string, string> | undefined)[] = [];
    const mins: (string | null)[] = [];
    const real = global.fetch;
    global.fetch = (async (_url: string, init?: { headers?: Record<string, string> }) => {
      seen.push(init?.headers);
      return { ok: false, status: 426, json: async () => ({ error: 'upgrade_required', min: '0.11.0' }) } as unknown as Response;
    }) as unknown as typeof fetch;
    setUpgradeListener((m) => mins.push(m));
    try {
      await expect(request('GET', '/v1/me')).rejects.toEqual(new ApiError(426, 'upgrade_required'));
    } finally {
      global.fetch = real;
      setUpgradeListener(null);
    }
    expect(seen[0]?.['X-Sky-App']).toBe(APP_VERSION);
    expect(mins).toEqual(['0.11.0']);
  });
});
