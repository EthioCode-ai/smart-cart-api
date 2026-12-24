// src/services/signinLog.test.js
// ============================================================
// THE ONLY WRITER TO login_events.
//
// Three properties, in order of how much damage breaking them does:
//
//   1. NO SECRET EVER REACHES THIS TABLE. Not a refresh token, not a
//      password, not a Google ID token. describeSession() takes a token
//      as a lookup key, which is exactly the shape of mistake that ends
//      with tokens in a log table, so it gets its own test.
//   2. A logging failure NEVER costs a user their sign-in. Every function
//      here swallows its errors; if one starts throwing, people get 500s
//      on login for the sake of a log row.
//   3. Refreshes do not drown the table. 30-minute access tokens mean ~48
//      refreshes a day per install; recording each one would make the
//      sign-in history unreadable.
// ============================================================
jest.mock('../models/db', () => ({ query: jest.fn() }));

const { query } = require('../models/db');
const {
  recordLoginEvent, recordRefreshIfChanged, stampSignupProvenance,
  touchLastSeen, describeSession, pruneExpiredLoginEvents, retentionDays,
} = require('./signinLog');

const req = (headers = {}, ip = '203.0.113.47') => ({ headers, ip });
const sql = () => query.mock.calls.map(([s]) => String(s)).join('\n');
const argsOf = (i = 0) => query.mock.calls[i][1];

beforeEach(() => {
  jest.clearAllMocks();
  query.mockResolvedValue({ rows: [], rowCount: 0 });
});
afterEach(() => {
  delete process.env.CAPTURE_SIGNIN_IP;
  delete process.env.SIGNIN_LOG_RETENTION_DAYS;
});

describe('no secret reaches the table', () => {
  test('describeSession stores context, and uses the token only to find the row', async () => {
    const token = 'eyJhbGciOiJIUzI1NiJ9.SUPER_SECRET_REFRESH_TOKEN.sig';
    await describeSession(token, {
      client: 'mobile', platform: 'ios', appVersion: '2.0.13',
      deviceModel: 'iPhone 14', ipPrefix: '203.0.113.0/24',
    });

    const [statement, params] = query.mock.calls[0];
    // The token appears as a WHERE key against refresh_tokens...
    expect(statement).toMatch(/UPDATE refresh_tokens/);
    expect(statement).toMatch(/WHERE token = \$1/);
    expect(params[0]).toBe(token);
    // ...and nowhere near login_events.
    expect(statement).not.toMatch(/login_events/);
  });

  test('a token passed as a failure reason is still never written to login_events', async () => {
    // Defensive: the signature makes this hard, but the cost of being
    // wrong is tokens sitting in a table the console displays.
    await recordLoginEvent(req(), {
      event: 'login', outcome: 'success', userId: 'u1', email: 'a@b.com',
      authMethod: 'password', failureReason: 'eyJ.A_TOKEN.sig',
    });
    expect(argsOf(0)).not.toContain('eyJ.A_TOKEN.sig');
  });

  test('a success never carries a failure reason', async () => {
    await recordLoginEvent(req(), {
      event: 'login', outcome: 'success', userId: 'u1',
      failureReason: 'wrong_password',
    });
    const params = argsOf(0);
    expect(params[3]).toBe('success');
    expect(params[4]).toBeNull();       // failure_reason
  });
});

describe('what gets recorded', () => {
  test('a sign-in records the client context and the coarse network', async () => {
    await recordLoginEvent(
      req({ 'x-client': 'mobile', 'x-app-platform': 'android', 'x-app-version': '2.0.13' }),
      { event: 'login', outcome: 'success', userId: 'u1', email: 'A@B.com', authMethod: 'password' },
    );
    const p = argsOf(0);
    expect(p[0]).toBe('u1');
    expect(p[1]).toBe('a@b.com');       // normalised
    expect(p[2]).toBe('login');
    expect(p[6]).toBe('mobile');
    expect(p[7]).toBe('android');
    expect(p[12]).toBe('203.0.113.0/24');
    expect(p[13]).toBeNull();           // exact ip withheld by default
  });

  test('the exact address is written only when the deployment opts in', async () => {
    process.env.CAPTURE_SIGNIN_IP = 'true';
    await recordLoginEvent(req(), { event: 'login', outcome: 'success', userId: 'u1' });
    expect(argsOf(0)[13]).toBe('203.0.113.47');
  });

  test('a failure against an unknown account records the email with no user', async () => {
    await recordLoginEvent(req(), {
      event: 'login', outcome: 'failure', userId: null,
      email: 'stranger@example.com', failureReason: 'no_such_account',
    });
    const p = argsOf(0);
    expect(p[0]).toBeNull();
    expect(p[1]).toBe('stranger@example.com');
    expect(p[4]).toBe('no_such_account');
  });

  test('an unknown event or outcome is refused rather than written', async () => {
    await recordLoginEvent(req(), { event: 'nonsense', outcome: 'success', userId: 'u1' });
    await recordLoginEvent(req(), { event: 'login', outcome: 'maybe', userId: 'u1' });
    expect(query).not.toHaveBeenCalled();
  });

  test('the recorded context is returned so callers need not re-read headers', async () => {
    const ctx = await recordLoginEvent(
      req({ 'x-app-version': '2.0.13' }),
      { event: 'login', outcome: 'success', userId: 'u1' },
    );
    expect(ctx.appVersion).toBe('2.0.13');
  });
});

describe('refreshes do not drown the table', () => {
  const ctxHeaders = { 'x-client': 'mobile', 'x-app-platform': 'ios', 'x-app-version': '2.0.13' };

  test('an unchanged refresh writes nothing', async () => {
    query.mockResolvedValueOnce({
      rows: [{ platform: 'ios', app_version: '2.0.13', ip_prefix: '203.0.113.0/24', client: 'mobile' }],
    });
    await recordRefreshIfChanged(req(ctxHeaders), 'u1');
    // One SELECT to compare, and no INSERT.
    expect(query).toHaveBeenCalledTimes(1);
    expect(sql()).not.toMatch(/INSERT INTO login_events/);
  });

  test('a refresh from a new network IS recorded', async () => {
    query.mockResolvedValueOnce({
      rows: [{ platform: 'ios', app_version: '2.0.13', ip_prefix: '198.51.100.0/24', client: 'mobile' }],
    });
    await recordRefreshIfChanged(req(ctxHeaders), 'u1');
    expect(sql()).toMatch(/INSERT INTO login_events/);
  });

  test('a refresh from a new app version IS recorded', async () => {
    query.mockResolvedValueOnce({
      rows: [{ platform: 'ios', app_version: '2.0.9', ip_prefix: '203.0.113.0/24', client: 'mobile' }],
    });
    await recordRefreshIfChanged(req(ctxHeaders), 'u1');
    expect(sql()).toMatch(/INSERT INTO login_events/);
  });

  test('the first refresh for an account, with nothing to compare, is recorded', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    await recordRefreshIfChanged(req(ctxHeaders), 'u1');
    expect(sql()).toMatch(/INSERT INTO login_events/);
  });

  test('if the comparison fails we record rather than silently drop', async () => {
    query.mockRejectedValueOnce(new Error('db down'));
    await recordRefreshIfChanged(req(ctxHeaders), 'u1');
    expect(sql()).toMatch(/INSERT INTO login_events/);
  });
});

describe('retention', () => {
  test('defaults to 90 days', () => {
    expect(retentionDays()).toBe(90);
  });

  test('is overridable, and nonsense falls back to the default', () => {
    process.env.SIGNIN_LOG_RETENTION_DAYS = '30';
    expect(retentionDays()).toBe(30);
    for (const bad of ['0', '-5', 'soon', '']) {
      process.env.SIGNIN_LOG_RETENTION_DAYS = bad;
      expect(retentionDays()).toBe(90);
    }
  });

  test('the sweep deletes by age and is parameterised, not interpolated', async () => {
    process.env.SIGNIN_LOG_RETENTION_DAYS = '30';
    await pruneExpiredLoginEvents();
    const [statement, params] = query.mock.calls[0];
    expect(statement).toMatch(/DELETE FROM login_events/);
    expect(statement).toMatch(/\$1/);
    expect(params).toEqual(['30']);
  });
});

describe('logging never costs a sign-in', () => {
  // Every one of these is called from inside an auth handler. If any
  // rejects, the handler's catch turns a successful login into a 500.
  const cases = [
    ['recordLoginEvent', () => recordLoginEvent(req(), { event: 'login', outcome: 'success', userId: 'u1' })],
    ['recordRefreshIfChanged', () => recordRefreshIfChanged(req(), 'u1')],
    ['stampSignupProvenance', () => stampSignupProvenance('u1', { client: 'mobile' })],
    ['touchLastSeen', () => touchLastSeen('u1')],
    ['describeSession', () => describeSession('tok', { client: 'mobile' })],
    ['pruneExpiredLoginEvents', () => pruneExpiredLoginEvents()],
  ];

  test.each(cases)('%s swallows a database failure', async (_name, call) => {
    query.mockRejectedValue(new Error('connection terminated'));
    await expect(call()).resolves.not.toThrow();
  });

  test('stampSignupProvenance only ever touches the one account', async () => {
    await stampSignupProvenance('u1', { client: 'mobile', platform: 'ios', appVersion: '2.0.13', ipPrefix: null });
    const [statement, params] = query.mock.calls[0];
    expect(statement).toMatch(/WHERE id = \$1/);
    expect(params[0]).toBe('u1');
  });
});
