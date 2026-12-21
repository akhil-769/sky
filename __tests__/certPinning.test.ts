/**
 * @jest-environment node
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require('../plugins/withCertPinning.js');

describe('certificate pinning config', () => {
  const now = new Date('2027-01-01T00:00:00Z');
  it('pins Let’s Encrypt’s roots for an https API host, with an expiry', () => {
    const c = plugin.pinningConfig({ EXPO_PUBLIC_SKY_API: 'https://api.sky.example/' }, now);
    expect(c.host).toBe('api.sky.example');
    expect(c.pins).toHaveLength(2);
    expect(c.expiration).toBe('2028-07-02');
    const xml = plugin.networkSecurityXml(c);
    expect(xml).toContain('<domain includeSubdomains="false">api.sky.example</domain>');
    expect(xml).toContain('cleartextTrafficPermitted="false"');
    expect(xml.match(/<pin digest="SHA-256">/g)).toHaveLength(2);
    expect(plugin.iosPinnedDomains(c)['api.sky.example'].NSPinnedCAIdentities).toHaveLength(2);
  });
  it('leaves development (http) builds alone', () => {
    expect(plugin.pinningConfig({ EXPO_PUBLIC_SKY_API: 'http://127.0.0.1:8787' }, now)).toBeNull();
    expect(plugin.pinningConfig({}, now)).toBeNull();
  });
  it('refuses a single pin or a malformed one', () => {
    expect(() => plugin.pinningConfig({ EXPO_PUBLIC_SKY_API: 'https://a.b', SKY_TLS_PINS: 'C5+lpZ7tcVwmwQIMcRtPbsQtWLABXhQzejna0wHFr8M=' }, now)).toThrow('at least two');
    expect(() => plugin.pinningConfig({ EXPO_PUBLIC_SKY_API: 'https://a.b', SKY_TLS_PINS: 'x,y' }, now)).toThrow('not a base64');
  });
});
