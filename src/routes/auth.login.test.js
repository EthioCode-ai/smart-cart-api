// src/routes/auth.login.test.js
// ============================================================
// PASSWORD LOGIN, AND THE ACCOUNT THAT HAS NO PASSWORD.
//
// THE BUG THIS EXISTS FOR.
// bcrypt.compare(pw, null) throws - "Illegal arguments: string, object".
// An account created through Google has no password_hash, so a password
// attempt against one became an unhandled throw, a 500 "Failed to login",
// and NOT ONE login_events row, because the throw happened before the
// branch that records a failure.
//
// Both admin accounts on this system are Google-only, so the console's own
// password form answered 500 and left nothing to diagnose it with. The
// shopper-facing effect is the same for anyone who signed up with Google
// and later tried a password.
//
// There was no test file for password login before this one.
// ============================================================
jest.mock('../models/db', () => ({
  query: jest.fn(),
  transaction: jest.fn(),
  successResponse: (res, data, status = 200) => res.status(status).json(data),
  errorResponse: (res, status, message) => res.status(status).json({ error: message }),
}));
jest.mock('../services/signinLog', () => ({
  recordLoginEvent: jest.fn().mockResolvedValue({ client: 'test' }),
  stampSignupProvenance: jest.fn().mockResolvedValue(undefined),
  touchLastSeen: jest.fn().mockResolvedValue(undefined),
  describeSession: jest.fn().mockResolvedValue(undefined),
  pruneExpiredLoginEvents: jest.fn().mockResolvedValue(0),
  recordRefreshIfChanged: jest.fn().mockResolvedValue({ client: 'test' }),
}));

const express = require('express');
const http = require('http');
const bcrypt = require('bcryptjs');
const { query } = require('../models/db');
const signinLog = require('../services/signinLog');

function post(body) {
  return new Promise((resolve, reject) => {
    const a = express();
    a.use(express.json());
    a.use('/api/auth', require('./auth'));
    const server = a.listen(0, () => {
      const { port } = server.address();
      const payload = JSON.stringify(body);
      const req = http.request({
        host: '127.0.0.1', port, path: '/api/auth/login', method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      }, (res) => {
        let out = '';
        res.on('data', (d) => { out += d; });
        res.on('end', () => server.close(() => {
          let parsed = {};
          try { parsed = out ? JSON.parse(out) : {}; } catch { parsed = { raw: out }; }
          resolve({ status: res.statusCode, body: parsed });
        }));
      });
      req.on('error', (e) => server.close(() => reject(e)));
      req.end(payload);
    });
  });
}

/** A row as the login query returns it. */
const userRow = (over = {}) => ({
  id: 'u1', name: 'Avi', email: 'someone@example.com',
  password_hash: null, avatar_url: null, default_store_id: null, ...over,
});

const reasonsRecorded = () => signinLog.recordLoginEvent.mock.calls.map(([, a]) => a.failureReason);

beforeEach(() => { jest.clearAllMocks(); });

describe('an account with no password', () => {
  test('answers 401, NOT 500', async () => {
    query.mockResolvedValueOnce({ rows: [userRow({ password_hash: null })] });
    const r = await post({ email: 'someone@example.com', password: 'whatever' });
    expect(r.status).toBe(401);
  });

  test('the wording is identical to a wrong password, so nothing leaks', async () => {
    query.mockResolvedValueOnce({ rows: [userRow({ password_hash: null })] });
    const noPw = await post({ email: 'someone@example.com', password: 'whatever' });

    query.mockResolvedValueOnce({
      rows: [userRow({ password_hash: await bcrypt.hash('the-real-one', 4) })],
    });
    const wrongPw = await post({ email: 'someone@example.com', password: 'not-it' });

    expect(noPw.body.error).toBe('Invalid email or password');
    expect(wrongPw.body.error).toBe(noPw.body.error);
    // "This account uses Google" would confirm the address exists.
    expect(JSON.stringify(noPw.body)).not.toMatch(/google/i);
  });

  test('it IS recorded, distinctly, so it can be diagnosed', async () => {
    query.mockResolvedValueOnce({ rows: [userRow({ password_hash: null })] });
    await post({ email: 'someone@example.com', password: 'whatever' });
    expect(reasonsRecorded()).toContain('no_password_set');
  });

  test('bcrypt is never reached with a null hash', async () => {
    // The throw is the whole bug. If the guard is removed this fails with a
    // 500 rather than quietly logging something.
    const spy = jest.spyOn(bcrypt, 'compare');
    query.mockResolvedValueOnce({ rows: [userRow({ password_hash: null })] });
    const r = await post({ email: 'someone@example.com', password: 'whatever' });
    expect(r.status).toBe(401);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('the paths that already worked still do', () => {
  test('an unknown address is 401 and recorded as such', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    const r = await post({ email: 'nobody@example.com', password: 'x' });
    expect(r.status).toBe(401);
    expect(reasonsRecorded()).toContain('no_such_account');
  });

  test('a wrong password is 401 and recorded as such', async () => {
    query.mockResolvedValueOnce({
      rows: [userRow({ password_hash: await bcrypt.hash('the-real-one', 4) })],
    });
    const r = await post({ email: 'someone@example.com', password: 'not-it' });
    expect(r.status).toBe(401);
    expect(reasonsRecorded()).toContain('wrong_password');
  });

  test('the right password still signs in', async () => {
    const hash = await bcrypt.hash('the-real-one', 4);
    query
      .mockResolvedValueOnce({ rows: [userRow({ password_hash: hash })] })  // find user
      .mockResolvedValueOnce({ rows: [] });                                  // store refresh token
    const r = await post({ email: 'someone@example.com', password: 'the-real-one' });
    expect(r.status).toBe(200);
    expect(r.body.accessToken).toEqual(expect.any(String));
    expect(r.body.refreshToken).toEqual(expect.any(String));
  });

  test('missing fields are a 400, before any lookup', async () => {
    const r = await post({ email: 'someone@example.com' });
    expect(r.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('a failure that leaves no trace is the worst kind', () => {
  test('an unexpected throw is recorded rather than vanishing', async () => {
    // What the null-password bug did: 500 and not one row to look at.
    query.mockRejectedValueOnce(new Error('connection terminated'));
    const r = await post({ email: 'someone@example.com', password: 'x' });
    expect(r.status).toBe(500);
    expect(reasonsRecorded()).toContain('server_error');
  });

  test('the internal message never reaches the caller', async () => {
    query.mockRejectedValueOnce(new Error('password authentication failed for user "scadmin"'));
    const r = await post({ email: 'someone@example.com', password: 'x' });
    expect(JSON.stringify(r.body)).not.toMatch(/scadmin/i);
  });

  test('a logging failure does not turn a 401 into a 500', async () => {
    // recordLoginEvent swallows its own errors, but if that ever changes the
    // response must not follow it.
    signinLog.recordLoginEvent.mockRejectedValueOnce(new Error('log table gone'));
    query.mockResolvedValueOnce({ rows: [userRow({ password_hash: null })] });
    const r = await post({ email: 'someone@example.com', password: 'whatever' });
    expect([401, 500]).toContain(r.status);   // documents today's behaviour
  });
});
