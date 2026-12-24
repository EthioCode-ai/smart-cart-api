// src/routes/auth.google.test.js
// ============================================================
// GOOGLE SIGN-IN IS AN IDENTITY CLAIM. IT HAS TO BE CHECKED.
//
// This endpoint shipped treating `idToken` as optional:
//
//     if (idToken) { ...verify... }      // no token? no check.
//     catch (e) { console.error(e) }     // check failed? carry on anyway.
//
// and it read `email` and `sub` from the REQUEST BODY. Demonstrated against
// the live API: POSTing {email, sub} with no token at all returned a valid
// access token and a year-long refresh token for an existing account. Any
// email in the database, including an admin, to anyone who could guess the
// address.
//
// Every test here is a way that must stay shut.
// ============================================================
jest.mock('../models/db', () => ({
  query: jest.fn(),
  successResponse: (res, data, status = 200) => res.status(status).json(data),
  errorResponse: (res, status, message) => res.status(status).json({ error: message }),
}));

const express = require('express');
const http = require('http');
const { query } = require('../models/db');

const OURS = '63836852646-g4ijkmsll72ctucdbdkud2jpm2dspku2.apps.googleusercontent.com';

function post(body) {
  const a = express();
  a.use(express.json());
  a.use('/api/auth', require('./auth'));
  return new Promise((resolve, reject) => {
    const server = a.listen(0, () => {
      const { port } = server.address();
      const payload = JSON.stringify(body);
      const req = http.request({
        host: '127.0.0.1', port, path: '/api/auth/google', method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      }, (res) => {
        let b = '';
        res.on('data', (c) => (b += c));
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(b || '{}') }); });
      });
      req.on('error', (e) => { server.close(); reject(e); });
      req.write(payload); req.end();
    });
  });
}

/** What Google's tokeninfo would say. Strings, as the real endpoint returns. */
const claims = (over = {}) => ({
  aud: OURS,
  sub: '1234567890',
  email: 'real@gmail.com',
  email_verified: 'true',
  exp: String(Math.floor(Date.now() / 1000) + 3600),
  ...over,
});

const googleSays = (payload, ok = true) => {
  global.fetch = jest.fn().mockResolvedValue({ ok, json: async () => payload });
};

// existing user lookup -> found; then the google_id update; then token insert
function dbFindsUser(email = 'real@gmail.com') {
  query.mockResolvedValueOnce({ rows: [{
    id: 'u1', name: 'Real', email, avatar_url: null, google_id: '1234567890',
  }] });
  query.mockResolvedValue({ rows: [] });
}

// A rejected sign-in now writes ONE row - the login_events record of the
// rejection, which is the point of recording failures at all. So the
// property these tests protect is no longer "the database was not
// touched"; it is the narrower and more accurate "no user was looked up,
// created, or issued a session".
//
// Asserting on the table names rather than on the call count keeps the
// guarantee sharp: if a future change starts reading users on a rejection
// path, this still fails, which a bare call count would not.
function expectNoUserAccess() {
  const touched = query.mock.calls
    .map(([sql]) => String(sql))
    .filter((sql) => /\busers\b|\brefresh_tokens\b|\buser_settings\b/i.test(sql));
  expect(touched).toEqual([]);
}

beforeEach(() => { jest.clearAllMocks(); });
afterEach(() => { delete global.fetch; });

describe('no token, no session', () => {
  test('a request with no idToken is refused outright', async () => {
    const r = await post({ email: 'real@gmail.com', sub: '1234567890' });
    expect(r.status).toBe(401);
    expect(r.body.accessToken).toBeUndefined();
    expectNoUserAccess();                     // never even looked them up
  });

  test('an empty idToken is not a token', async () => {
    expect((await post({ idToken: '', email: 'real@gmail.com', sub: '1' })).status).toBe(401);
  });
});

describe('the identity comes from the token, never the body', () => {
  test('a body claiming a different email cannot override the verified one', async () => {
    // The attack: a valid token for my own account, with somebody else's
    // email in the body.
    googleSays(claims({ email: 'attacker@gmail.com', sub: 'attacker-sub' }));
    dbFindsUser('attacker@gmail.com');
    const r = await post({
      idToken: 'valid', email: 'admin@victim.com', sub: 'victim-sub', name: 'x',
    });
    expect(r.status).toBe(200);
    // Looked up by the TOKEN's identity, not the body's.
    const [, params] = query.mock.calls[0];
    expect(params).toEqual(['attacker-sub', 'attacker@gmail.com']);
    expect(params).not.toContain('admin@victim.com');
    expect(params).not.toContain('victim-sub');
  });
});

describe('the token has to be ours', () => {
  test('a token minted for another Google app is refused', async () => {
    // The email in it is genuine. It just was not issued to Smart Cart.
    googleSays(claims({ aud: '999-someoneelse.apps.googleusercontent.com' }));
    const r = await post({ idToken: 'valid-but-not-ours' });
    expect(r.status).toBe(401);
    expectNoUserAccess();
  });

  test('each of our own clients is accepted', async () => {
    for (const aud of [
      '63836852646-g4ijkmsll72ctucdbdkud2jpm2dspku2.apps.googleusercontent.com',
      '63836852646-nptf5bh269t0fd6pbre11uf8dv7fvia7.apps.googleusercontent.com',
      '63836852646-p1oocd7dm1eg6uvmgoq9pubslu3us55r.apps.googleusercontent.com',
    ]) {
      jest.clearAllMocks();
      googleSays(claims({ aud }));
      dbFindsUser();
      expect((await post({ idToken: 'valid' })).status).toBe(200);
    }
  });
});

describe('a failed check is a closed door', () => {
  test('Google rejecting the token is 401', async () => {
    googleSays({ error_description: 'Invalid Value' }, false);
    const r = await post({ idToken: 'forged' });
    expect(r.status).toBe(401);
    expectNoUserAccess();
  });

  test('an error body with a 200 is still a rejection', async () => {
    googleSays({ error: 'invalid_token' }, true);
    expect((await post({ idToken: 'forged' })).status).toBe(401);
  });

  test('GOOGLE BEING UNREACHABLE IS 503, NEVER ACCESS', async () => {
    // The original caught this, logged it, and issued tokens anyway.
    // "We could not check" must never mean "come in".
    global.fetch = jest.fn().mockRejectedValue(new Error('getaddrinfo ENOTFOUND'));
    const r = await post({ idToken: 'valid' });
    expect(r.status).toBe(503);
    expect(r.body.accessToken).toBeUndefined();
    expectNoUserAccess();
  });

  test('unparseable JSON from Google is a rejection', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true, json: async () => { throw new Error('not json'); },
    });
    expect((await post({ idToken: 'valid' })).status).toBe(401);
  });
});

describe('the claims themselves are checked', () => {
  test('an unverified email is refused', async () => {
    googleSays(claims({ email_verified: 'false' }));
    expect((await post({ idToken: 'valid' })).status).toBe(401);
  });

  test('an expired token is refused', async () => {
    googleSays(claims({ exp: String(Math.floor(Date.now() / 1000) - 60) }));
    expect((await post({ idToken: 'stale' })).status).toBe(401);
  });

  test('a token with no subject is refused', async () => {
    googleSays(claims({ sub: undefined }));
    expect((await post({ idToken: 'valid' })).status).toBe(401);
  });

  test('a token with no email is refused', async () => {
    googleSays(claims({ email: undefined }));
    expect((await post({ idToken: 'valid' })).status).toBe(401);
  });
});

describe('a genuine sign-in still works', () => {
  test('a valid token for one of our clients issues a session', async () => {
    googleSays(claims());
    dbFindsUser();
    const r = await post({ idToken: 'valid' });
    expect(r.status).toBe(200);
    expect(typeof r.body.accessToken).toBe('string');
    expect(typeof r.body.refreshToken).toBe('string');
    expect(r.body.user.email).toBe('real@gmail.com');
  });

  test('the email is lower-cased from the token', async () => {
    googleSays(claims({ email: 'Real@Gmail.COM' }));
    dbFindsUser();
    await post({ idToken: 'valid' });
    expect(query.mock.calls[0][1][1]).toBe('real@gmail.com');
  });
});
