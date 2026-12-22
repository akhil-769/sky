import { OFF, parseSetting, proxyOf, ORBOT } from '@/features/network/networkProtection';

jest.mock('expo', () => ({ requireOptionalNativeModule: () => null }));
jest.mock('expo-secure-store', () => ({}));

describe('Network Protection settings', () => {
  it('accepts Tor and well-formed custom proxies', () => {
    expect(parseSetting({ mode: 'tor' })).toEqual({ mode: 'tor' });
    expect(proxyOf({ mode: 'tor' })).toEqual(ORBOT);
    expect(parseSetting({ mode: 'custom', kind: 'socks', host: 'proxy.example.org', port: 1080 })).toEqual({ mode: 'custom', kind: 'socks', host: 'proxy.example.org', port: 1080 });
    expect(parseSetting({ mode: 'custom', kind: 'http', host: '10.0.0.2', port: 3128 }).mode).toBe('custom');
  });
  it('anything malformed means off (never a half-applied proxy)', () => {
    for (const bad of [null, 'tor', {}, { mode: 'custom', kind: 'ftp', host: 'a.b', port: 1 }, { mode: 'custom', kind: 'socks', host: 'a b', port: 1 },
      { mode: 'custom', kind: 'socks', host: 'x.org', port: 0 }, { mode: 'custom', kind: 'socks', host: 'x.org', port: 70000 },
      { mode: 'custom', kind: 'socks', host: 'x.org/path', port: 80 }, { mode: 'custom', kind: 'socks', host: '-x.org', port: 80 }]) {
      expect(parseSetting(bad)).toEqual(OFF);
    }
    expect(proxyOf(OFF)).toBeNull();
  });
});
