// src/server.health.test.js
// ============================================================
// THE FIRST TEST THAT CAN REQUIRE src/server.js AT ALL.
//
// Until the require.main guard went in, importing this module bound a
// port and started the drive-time, SCA and VEPI workers as a side effect
// of the import. So /health - the endpoint Render polls, and the one
// thing that says which build is serving - had no test, and neither did
// the fact that every route is actually mounted.
//
// What is being protected:
//
//   1. The build identifier is reported on BOTH paths. It was added
//      precisely because a healthy 200 was not evidence that a deploy had
//      taken; a 503 that cannot say which build it is would repeat the
//      same gap at the worst moment.
//   2. Off Render, commit and branch are null rather than fabricated.
//   3. Importing this module still starts nothing.
// ============================================================
jest.mock('./models/db', () => ({
  pool: { query: jest.fn() },
  query: jest.fn(),
  transaction: jest.fn(),
  successResponse: (res, data, status = 200) => res.status(status).json(data),
  errorResponse: (res, status, message) => res.status(status).json({ error: message }),
}));

const http = require('http');
const { pool } = require('./models/db');

// Requiring this is the thing that used to be impossible.
const app = require('./server');

function get(path) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const { port } = server.address();
      http.get({ host: '127.0.0.1', port, path }, (res) => {
        let body = '';
        res.on('data', (d) => { body += d; });
        res.on('end', () => {
          server.close(() => {
            let parsed = null;
            try { parsed = JSON.parse(body); } catch { /* left null */ }
            resolve({ status: res.statusCode, body: parsed, raw: body });
          });
        });
      }).on('error', (e) => server.close(() => reject(e)));
    });
  });
}

beforeEach(() => { jest.clearAllMocks(); });

describe('importing the module starts nothing', () => {
  test('no server was bound by the require itself', () => {
    const bound = process._getActiveHandles()
      .filter((h) => h && h.constructor && h.constructor.name === 'Server');
    expect(bound).toHaveLength(0);
  });

  test('the module exports the app, and startServer for anyone who wants one', () => {
    expect(typeof app).toBe('function');          // the express app itself
    expect(typeof app.startServer).toBe('function');
    expect(app.app).toBe(app);
  });
});

describe('/health reports which build is answering', () => {
  test('healthy: 200, connected, and a build block', async () => {
    pool.query.mockResolvedValue({ rows: [{ '?column?': 1 }] });
    const r = await get('/health');
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('healthy');
    expect(r.body.database).toBe('connected');
    expect(r.body.build).toEqual(expect.objectContaining({
      commit: null,            // not running on Render
      branch: null,
      startedAt: expect.any(String),
      uptimeSeconds: expect.any(Number),
    }));
  });

  test('UNhealthy: 503, and the build block is still there', async () => {
    // The whole point. A deploy that half-works is exactly when "which
    // build is this?" matters, so the 503 must answer it too.
    pool.query.mockRejectedValue(new Error('connection terminated'));
    const r = await get('/health');
    expect(r.status).toBe(503);
    expect(r.body.status).toBe('unhealthy');
    expect(r.body.database).toBe('disconnected');
    expect(r.body.build).toEqual(expect.objectContaining({
      startedAt: expect.any(String),
      uptimeSeconds: expect.any(Number),
    }));
  });

  test('a database failure is reported, never leaked', async () => {
    pool.query.mockRejectedValue(new Error('password authentication failed for user "scadmin"'));
    const r = await get('/health');
    expect(r.status).toBe(503);
    // The message must not travel: it names the database user.
    expect(r.raw).not.toMatch(/scadmin|password/i);
  });

  test('startedAt is fixed at boot; uptime is what moves', async () => {
    pool.query.mockResolvedValue({ rows: [] });
    const a = await get('/health');
    const b = await get('/health');
    expect(b.body.build.startedAt).toBe(a.body.build.startedAt);
    expect(b.body.build.uptimeSeconds).toBeGreaterThanOrEqual(a.body.build.uptimeSeconds);
  });
});

describe('the app is actually assembled', () => {
  test('the root route answers', async () => {
    const r = await get('/');
    expect(r.status).toBe(200);
    expect(r.body.service).toBe('Smart Cart API');
  });

  test('an unknown path is a 404, not a hang or a 500', async () => {
    const r = await get('/definitely-not-a-route');
    expect(r.status).toBe(404);
  });

  test('a protected route is mounted and refuses an unauthenticated caller', async () => {
    // Proves the admin router is wired, without needing a session: the
    // answer must be 401, never 200 and never 404.
    const r = await get('/api/admin/users');
    expect(r.status).toBe(401);
  });
});
