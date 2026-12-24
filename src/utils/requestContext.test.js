// src/utils/requestContext.test.js
// ============================================================
// THE ONE MODULE THAT READS IDENTIFYING INFORMATION.
//
// Two things are being protected here, and they pull in opposite
// directions:
//
//   1. An exact IP must NOT be stored unless the deployment has opted in.
//      Getting this wrong stores personal data nobody asked to collect.
//   2. The coarse network prefix must be RIGHT. A /24 that silently
//      became a /32 would be an exact address wearing a safe label.
//
// Plus the rule that outranks both: none of this may ever throw. A
// malformed header is a reason to record less, never to fail a sign-in.
// ============================================================
const { requestContext, ipPrefix, clientIp } = require('./requestContext');

const req = (headers = {}, ip = '203.0.113.47') => ({ headers, ip });

afterEach(() => { delete process.env.CAPTURE_SIGNIN_IP; });

describe('reducing an address to its network', () => {
  test('IPv4 keeps three octets and becomes a /24', () => {
    expect(ipPrefix('203.0.113.47')).toBe('203.0.113.0/24');
    expect(ipPrefix('8.8.8.8')).toBe('8.8.8.0/24');
  });

  test('the last octet is DISCARDED, not zeroed in name only', () => {
    // The whole privacy claim rests on this: two addresses on one /24
    // must be indistinguishable afterwards.
    expect(ipPrefix('203.0.113.1')).toBe(ipPrefix('203.0.113.254'));
  });

  test('IPv6 keeps three hextets and becomes a /48', () => {
    expect(ipPrefix('2001:db8:1234:5678::1')).toBe('2001:db8:1234::/48');
  });

  test('IPv6 is lower-cased so the same network compares equal', () => {
    expect(ipPrefix('2001:DB8:ABCD:1::1')).toBe(ipPrefix('2001:db8:abcd:9::9'));
  });

  test('anything that is not an address yields null rather than a stored guess', () => {
    for (const bad of [
      null, undefined, '', 'not-an-ip', '1.2.3', '1.2.3.4.5',
      '999.1.1.1', '1.1.1.-1', 'DROP TABLE users',
      '2001:db8::1::2',          // '::' twice is not an address
      '2001:db8:1234:5678',      // too few groups, uncompressed
      'gggg::1',                 // not hex
    ]) {
      expect(ipPrefix(bad)).toBeNull();
    }
  });

  test('the unspecified and loopback addresses are not an origin', () => {
    // '::' used to yield the string '::::/48' - not an address at all, but
    // it would have been stored as one.
    expect(ipPrefix('::')).toBeNull();
    expect(ipPrefix('::1')).toBeNull();
  });

  test('compressed zero runs are expanded before the prefix is taken', () => {
    expect(ipPrefix('2001:db8::1')).toBe('2001:db8:0::/48');
    expect(ipPrefix('2001:db8:1::ffff')).toBe('2001:db8:1::/48');
    // Leading zeros inside a group do not change the network.
    expect(ipPrefix('2001:0db8:0001::1')).toBe('2001:db8:1::/48');
  });

  test('a full uncompressed address is handled too', () => {
    expect(ipPrefix('2001:0db8:1234:5678:0000:0000:0000:0001'))
      .toBe('2001:db8:1234::/48');
  });
});

describe('reading the client address', () => {
  test('an IPv4-mapped IPv6 address is unwrapped to the IPv4 it is', () => {
    expect(clientIp({ ip: '::ffff:203.0.113.47' })).toBe('203.0.113.47');
    expect(ipPrefix(clientIp({ ip: '::ffff:203.0.113.47' }))).toBe('203.0.113.0/24');
  });

  test('a missing ip is null, not a crash', () => {
    expect(clientIp({})).toBeNull();
    expect(clientIp(null)).toBeNull();
  });
});

describe('exact IP capture is off unless asked for', () => {
  test('by default the exact address is NOT returned', () => {
    const ctx = requestContext(req());
    expect(ctx.ip).toBeNull();
    expect(ctx.ipPrefix).toBe('203.0.113.0/24');   // the coarse one still is
  });

  test('only the exact string "true" turns it on', () => {
    for (const v of ['false', '1', 'yes', 'TRUE', '', 'on']) {
      process.env.CAPTURE_SIGNIN_IP = v;
      expect(requestContext(req()).ip).toBeNull();
    }
    process.env.CAPTURE_SIGNIN_IP = 'true';
    expect(requestContext(req()).ip).toBe('203.0.113.47');
  });

  test('turning it on does not change the coarse prefix', () => {
    process.env.CAPTURE_SIGNIN_IP = 'true';
    expect(requestContext(req()).ipPrefix).toBe('203.0.113.0/24');
  });
});

describe('reading client headers', () => {
  test('the app headers are picked up', () => {
    const ctx = requestContext(req({
      'x-client': 'mobile',
      'x-app-platform': 'ios',
      'x-app-version': '2.0.13',
      'x-os-version': '17.2',
      'x-device-model': 'iPhone 14 Pro',
      'user-agent': 'SmartCart/2.0.13',
    }));
    expect(ctx).toMatchObject({
      client: 'mobile', platform: 'ios', appVersion: '2.0.13',
      osVersion: '17.2', deviceModel: 'iPhone 14 Pro',
    });
  });

  test('a caller that sends nothing yields nulls, which is itself the signal', () => {
    const ctx = requestContext(req({}));
    expect(ctx.platform).toBeNull();
    expect(ctx.appVersion).toBeNull();
    expect(ctx.deviceModel).toBeNull();
    expect(ctx.client).toBe('unknown');    // not our app
  });

  test('a browser user agent is inferred as the portal', () => {
    const ctx = requestContext(req({ 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/120' }));
    expect(ctx.client).toBe('admin-portal');
  });

  test('an explicit x-client beats the inference', () => {
    const ctx = requestContext(req({
      'x-client': 'mobile', 'user-agent': 'Mozilla/5.0 (iPhone)',
    }));
    expect(ctx.client).toBe('mobile');
  });

  test('control characters are stripped so a header cannot inject log lines', () => {
    const ctx = requestContext(req({ 'x-app-version': '2.0\r\nX-Injected: yes' }));
    expect(ctx.appVersion).not.toMatch(/[\r\n]/);
    expect(ctx.appVersion).toBe('2.0X-Injected: yes');
  });

  test('an over-long header is truncated to its column width, not left to raise 22001', () => {
    const ctx = requestContext(req({
      'x-device-model': 'M'.repeat(5000),
      'x-app-version': 'v'.repeat(500),
    }));
    expect(ctx.deviceModel).toHaveLength(64);
    expect(ctx.appVersion).toHaveLength(32);
  });

  test('a repeated header takes the first value rather than an array', () => {
    const ctx = requestContext(req({ 'x-app-platform': ['ios', 'android'] }));
    expect(ctx.platform).toBe('ios');
  });

  test('a whitespace-only header is null, not an empty string', () => {
    expect(requestContext(req({ 'x-app-version': '   ' })).appVersion).toBeNull();
  });
});

describe('it never throws', () => {
  test('a request with no headers at all still yields a context', () => {
    for (const weird of [null, undefined, {}, { headers: null }, { headers: 'nope' }]) {
      const ctx = requestContext(weird);
      expect(ctx).toHaveProperty('ipPrefix');
      expect(ctx).toHaveProperty('ip', null);
    }
  });
});
