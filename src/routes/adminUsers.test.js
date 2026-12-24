// src/routes/adminUsers.test.js
// ============================================================
// Role management is one click from locking yourself out of the console.
// These are the three rules that stop that, plus the audit that makes a
// change answerable afterwards.
// ============================================================
jest.mock('../models/db', () => ({
  query: jest.fn(),
  successResponse: (res, data, status = 200) => res.status(status).json(data),
  errorResponse: (res, status, message) => res.status(status).json({ error: message }),
}));
jest.mock('../services/adminAudit', () => ({ record: jest.fn(), diff: jest.requireActual('../services/adminAudit').diff }));

const express = require('express');
const http = require('http');
const { query } = require('../models/db');
const audit = require('../services/adminAudit');

const ME = 'admin-1';

function call(method, path, body) {
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => { req.user = { id: ME, email: 'me@x.com' }; next(); });
  a.use('/u', require('./adminUsers'));
  return new Promise((resolve, reject) => {
    const server = a.listen(0, () => {
      const { port } = server.address();
      const payload = body === undefined ? null : JSON.stringify(body);
      const req = http.request({
        host: '127.0.0.1', port, path, method,
        headers: payload
          ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
          : {},
      }, (res) => {
        let b = '';
        res.on('data', (c) => (b += c));
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(b || '{}') }); });
      });
      req.on('error', (e) => { server.close(); reject(e); });
      if (payload) req.write(payload);
      req.end();
    });
  });
}

beforeEach(() => jest.clearAllMocks());

describe('you cannot lock yourself out', () => {
  test('changing your OWN role is refused', async () => {
    query.mockResolvedValueOnce({ rowCount: 1, rows: [{ id: ME, email: 'me@x.com', role: 'admin' }] });
    const r = await call('POST', `/u/${ME}/role`, { role: 'user' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/your own role/i);
    expect(query).toHaveBeenCalledTimes(1);        // looked them up, wrote nothing
  });

  test('demoting the LAST admin is refused', async () => {
    query.mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'other', email: 'o@x.com', role: 'admin' }] });
    query.mockResolvedValueOnce({ rows: [{ n: 1 }] });     // only one admin exists
    const r = await call('POST', '/u/other/role', { role: 'user' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/last admin/i);
  });

  test('demoting an admin when others remain is allowed', async () => {
    query.mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'other', email: 'o@x.com', role: 'admin' }] });
    query.mockResolvedValueOnce({ rows: [{ n: 3 }] });
    query.mockResolvedValueOnce({ rows: [{ id: 'other', email: 'o@x.com', role: 'user' }] });
    const r = await call('POST', '/u/other/role', { role: 'user' });
    expect(r.status).toBe(200);
    expect(r.body.user.role).toBe('user');
  });
});

describe('the role itself is validated', () => {
  test.each(['superadmin', 'owner', '', null, 'ADMIN'])('%p is refused', async (role) => {
    const r = await call('POST', '/u/other/role', { role });
    expect(r.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  test('a missing account is 404, not a silent no-op', async () => {
    query.mockResolvedValueOnce({ rowCount: 0, rows: [] });
    expect((await call('POST', '/u/nobody/role', { role: 'admin' })).status).toBe(404);
  });

  test('setting the role it already has writes nothing', async () => {
    query.mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'o', email: 'o@x.com', role: 'admin' }] });
    const r = await call('POST', '/u/o/role', { role: 'admin' });
    expect(r.body.changed).toBe(false);
    expect(audit.record).not.toHaveBeenCalled();
  });
});

describe('every change is answerable afterwards', () => {
  test('a grant is audited with who did it and what it was before', async () => {
    query.mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'o', email: 'o@x.com', role: 'user' }] });
    query.mockResolvedValueOnce({ rows: [{ id: 'o', email: 'o@x.com', role: 'admin' }] });
    await call('POST', '/u/o/role', { role: 'admin', note: 'runs the shop' });
    expect(audit.record).toHaveBeenCalledTimes(1);
    const [, entry] = audit.record.mock.calls[0];
    expect(entry.action).toBe('user.role');
    expect(entry.before.role).toBe('user');
    expect(entry.after.role).toBe('admin');
    expect(entry.note).toBe('runs the shop');
  });

  test('revoking sessions is audited and reports the count', async () => {
    query.mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'o', email: 'o@x.com' }] });
    query.mockResolvedValueOnce({ rowCount: 7 });
    const r = await call('POST', '/u/o/revoke-sessions', {});
    expect(r.body.revoked).toBe(7);
    expect(audit.record.mock.calls[0][1].action).toBe('user.revoke_sessions');
  });
});

describe('the diff stored is a diff', () => {
  const { diff } = jest.requireActual('../services/adminAudit');
  test('only changed fields are kept', () => {
    const d = diff({ a: 1, b: 2, c: 3 }, { a: 1, b: 99, c: 3 });
    expect(d.changed).toEqual(['b']);
    expect(d.before).toEqual({ b: 2 });
    expect(d.after).toEqual({ b: 99 });
  });
  test('an unchanged row produces nothing to record', () => {
    expect(diff({ a: 1 }, { a: 1 }).changed).toEqual([]);
  });
});
