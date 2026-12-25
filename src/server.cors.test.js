// src/server.cors.test.js
// ============================================================
// THE ALLOW-LIST HAS TO MATCH WHAT OUR OWN CLIENTS SEND.
//
// THE OUTAGE THIS EXISTS TO PREVENT.
// Sign-in provenance added X-Client and X-App-Platform to the admin
// portal's requests. Those are not "simple" headers, so every call began
// with a CORS preflight; the server's allowedHeaders still listed only
// Content-Type and Authorization; the browser compared the two, found
// X-Client missing, and REFUSED TO SEND THE REQUEST.
//
// The portal showed "Failed to fetch" and the API saw nothing at all -
// which is why login_events held no record of the failed sign-ins and the
// cause was invisible from the server side. Nobody could sign in to the
// console until this was fixed.
//
// The mobile app never noticed, because React Native's fetch does not
// enforce CORS. A browser-only break, from a change that looked harmless.
//
// So this reads the headers out of the CLIENT SOURCE FILES and asserts the
// server permits each one. Add a header to either client without adding it
// here and this fails, instead of the console going down.
// ============================================================
const fs = require('fs');
const path = require('path');
const http = require('http');

jest.mock('./models/db', () => ({
  pool: { query: jest.fn().mockResolvedValue({ rows: [] }) },
  query: jest.fn().mockResolvedValue({ rows: [] }),
  transaction: jest.fn(),
  successResponse: (res, data, status = 200) => res.status(status).json(data),
  errorResponse: (res, status, message) => res.status(status).json({ error: message }),
}));

const app = require('./server');

const ROOT = path.join(__dirname, '..');
const PORTAL_API = path.join(ROOT, 'admin', 'src', 'api.js');
const MOBILE_HEADERS = path.join(
  ROOT, '..', '..', 'Downloads', 'smart-cart-app-final', 'smart-cart-app',
  'src', 'services', 'clientHeaders.js',
);

/** Every 'X-...' header literal in a source file, lower-cased. */
function headersDeclaredIn(file) {
  if (!fs.existsSync(file)) return null;          // mobile repo may not be present
  const src = fs.readFileSync(file, 'utf8');
  const found = new Set();
  for (const m of src.matchAll(/['"`](X-[A-Za-z-]+)['"`]/g)) found.add(m[1].toLowerCase());
  return [...found];
}

/** Send a real CORS preflight and return the allow-headers it answers with. */
function preflight(requestHeaders) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const { port } = server.address();
      const req = http.request({
        host: '127.0.0.1', port, path: '/api/auth/login', method: 'OPTIONS',
        headers: {
          Origin: 'https://smart-cart-admin-pi.vercel.app',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': requestHeaders,
        },
      }, (res) => {
        res.resume();
        res.on('end', () => server.close(() => resolve({
          status: res.statusCode,
          allowed: String(res.headers['access-control-allow-headers'] || '')
            .split(',').map((h) => h.trim().toLowerCase()).filter(Boolean),
        })));
      });
      req.on('error', (e) => server.close(() => reject(e)));
      req.end();
    });
  });
}

describe('the server permits the headers our clients send', () => {
  test('the admin portal\'s headers are all allowed', async () => {
    const wanted = headersDeclaredIn(PORTAL_API);
    expect(wanted).not.toBeNull();
    expect(wanted.length).toBeGreaterThan(0);        // the file really does set some

    const { allowed } = await preflight(wanted.join(','));
    const missing = wanted.filter((h) => !allowed.includes(h));
    expect(missing).toEqual([]);                      // names them on failure
  });

  test('the mobile client\'s headers are all allowed, when that repo is present', async () => {
    const wanted = headersDeclaredIn(MOBILE_HEADERS);
    if (wanted === null) return;                      // repo not checked out here
    const { allowed } = await preflight(wanted.join(','));
    expect(wanted.filter((h) => !allowed.includes(h))).toEqual([]);
  });

  test('the headers that broke the portal are named explicitly', async () => {
    // Belt and braces: even if both client files are refactored away, these
    // two must stay allowed, because a deployed build is still sending them.
    const { allowed } = await preflight('content-type,x-client,x-app-platform');
    expect(allowed).toEqual(expect.arrayContaining(['x-client', 'x-app-platform']));
  });

  test('the basics are still allowed', async () => {
    const { allowed } = await preflight('content-type,authorization');
    expect(allowed).toEqual(expect.arrayContaining(['content-type', 'authorization']));
  });

  test('a preflight succeeds rather than erroring', async () => {
    const { status } = await preflight('content-type,x-client');
    expect([200, 204]).toContain(status);
  });
});
