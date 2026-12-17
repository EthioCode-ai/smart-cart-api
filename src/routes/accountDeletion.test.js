// src/routes/accountDeletion.test.js
// ============================================================
// Statement-order validation for DELETE /api/auth/account.
//
// No database: transaction() is mocked with a recording client, so these
// tests assert the exact SQL sequence the endpoint emits at runtime.
//
// WHY THIS EXISTS
// ---------------
// The dangerous failure mode in this endpoint is ORDER, not syntax:
//
//   * Reassigning contributions AFTER deleting the user row is useless -
//     layout_contributions.user_id and store_contributions.user_id are
//     ON DELETE CASCADE, so the rows are already gone. That is silent,
//     irreversible loss of crowdsourced data.
//
//   * Deleting before the seven NO ACTION columns are released fails with
//     error 23503 for every real user.
//
// Neither shows up in a type-check, and neither shows up in a smoke test
// against a database where the user happens to have no contributions. So
// the order is pinned here instead.
// ============================================================

const DELETED_USER_ID = '00000000-0000-0000-0000-0000000000de';

// jest.mock factories may only close over names beginning with "mock".
let mockRecorded = [];
let mockDeleteRowCount = 1;
let mockUserId = 'user-under-test';
let mockThrowOnDelete = null;

jest.mock('../models/db', () => ({
  query: jest.fn(),
  transaction: jest.fn(async (callback) => {
    const client = {
      query: jest.fn(async (text, params) => {
        const normalized = text.replace(/\s+/g, ' ').trim();
        mockRecorded.push({ sql: normalized, params });

        if (/^DELETE FROM users/i.test(normalized)) {
          if (mockThrowOnDelete) throw mockThrowOnDelete;
          return {
            rowCount: mockDeleteRowCount,
            rows: mockDeleteRowCount ? [{ id: mockUserId }] : [],
          };
        }
        return { rowCount: 2, rows: [] };
      }),
    };
    return callback(client);
  }),
  successResponse: (res, data, status = 200) => res.status(status).json(data),
  errorResponse: (res, status, message) => res.status(status).json({ error: message }),
}));

jest.mock('../middleware/auth', () => ({
  authenticate: (req, _res, next) => { req.user = { id: mockUserId }; next(); },
  optionalAuth: (req, _res, next) => next(),
  generateAccessToken: () => 'access',
  generateRefreshToken: () => 'refresh',
  verifyRefreshToken: () => ({ userId: mockUserId }),
}));

const express = require('express');
const http = require('http');
const router = require('./auth');

function call() {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', router);

  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const { port } = server.address();
      const req = http.request(
        { host: '127.0.0.1', port, path: '/api/auth/account', method: 'DELETE' },
        (res) => {
          let body = '';
          res.on('data', (c) => (body += c));
          res.on('end', () => {
            server.close();
            resolve({ status: res.statusCode, body: JSON.parse(body || '{}') });
          });
        }
      );
      req.on('error', (e) => { server.close(); reject(e); });
      req.end();
    });
  });
}

// The seven nullable columns that reference users(id) with NO ACTION.
// All ten blocking FKs confirmed against the LIVE database, not the
// migration files - the two disagree. store_prices.scanned_by and both
// family_links columns exist only in production, and the self-verifying
// migration is what caught them.
const RELEASE_COLUMNS = [
  ['store_entrances', 'created_by'],
  ['store_aisles', 'created_by'],
  ['aisle_departments', 'created_by'],
  ['aisle_products', 'created_by'],
  ['layout_contributions', 'reviewed_by'],
  ['list_items', 'added_by'],
  ['recipes', 'created_by'],
  ['store_prices', 'scanned_by'],
];

const REASSIGN_TABLES = ['layout_contributions', 'store_contributions'];

const indexOfDelete = () =>
  mockRecorded.findIndex((r) => /^DELETE FROM users/i.test(r.sql));

beforeEach(() => {
  mockRecorded = [];
  mockDeleteRowCount = 1;
  mockUserId = 'user-under-test';
  mockThrowOnDelete = null;
});

describe('DELETE /api/auth/account', () => {
  test('succeeds and reports which contributions were anonymized', async () => {
    const { status, body } = await call();
    expect(status).toBe(200);
    expect(body.deleted).toBe(true);
    expect(body.contributionsAnonymized).toEqual({
      layout_contributions: 2,
      store_contributions: 2,
    });
  });

  test('releases every blocking NO ACTION column before deleting', async () => {
    await call();
    const deleteAt = indexOfDelete();
    expect(deleteAt).toBeGreaterThan(-1);

    for (const [table, column] of RELEASE_COLUMNS) {
      const at = mockRecorded.findIndex(
        (r) => r.sql === `UPDATE ${table} SET ${column} = NULL WHERE ${column} = $1`
      );
      expect(`${table}.${column} released at index ${at}`)
        .not.toBe(`${table}.${column} released at index -1`);
      // Must happen BEFORE the delete, or Postgres raises 23503.
      expect(at).toBeLessThan(deleteAt);
    }
  });

  test('reassigns contributions to the sentinel BEFORE deleting, not after', async () => {
    await call();
    const deleteAt = indexOfDelete();

    for (const table of REASSIGN_TABLES) {
      const at = mockRecorded.findIndex(
        (r) => r.sql === `UPDATE ${table} SET user_id = $2 WHERE user_id = $1`
      );
      expect(`${table} reassigned at index ${at}`)
        .not.toBe(`${table} reassigned at index -1`);

      // The whole point: after the DELETE, CASCADE has already removed
      // these rows and the reassignment is a no-op on nothing.
      expect(at).toBeLessThan(deleteAt);

      expect(mockRecorded[at].params).toEqual(['user-under-test', DELETED_USER_ID]);
    }
  });

  test('the user delete is the final statement', async () => {
    await call();
    expect(indexOfDelete()).toBe(mockRecorded.length - 1);
  });

  // family_links.inviter_id / invitee_id are NOT NULL, so they cannot be
  // released - the row has to go. A link to someone who no longer exists
  // is not a link. Must happen before the user delete or it hits 23503.
  test('deletes family_links rather than trying to null them', async () => {
    await call();
    const at = mockRecorded.findIndex((r) => /^DELETE FROM family_links/i.test(r.sql));
    expect(`family_links deleted at index ${at}`)
      .not.toBe('family_links deleted at index -1');
    expect(at).toBeLessThan(indexOfDelete());
    // both sides of the relationship, and scoped to this user only
    expect(mockRecorded[at].sql).toMatch(/inviter_id = \$1/);
    expect(mockRecorded[at].sql).toMatch(/invitee_id = \$2/);
    expect(mockRecorded[at].params).toEqual(['user-under-test', 'user-under-test']);
  });

  // The NOT NULL columns must never be sent an UPDATE ... = NULL, which
  // would fail with 23502 and roll the whole deletion back.
  test('never attempts to null a NOT NULL reference', async () => {
    await call();
    const bad = mockRecorded.filter((r) => /UPDATE family_links/i.test(r.sql));
    expect(bad).toEqual([]);
  });

  test('never reassigns contributions to NULL', async () => {
    await call();
    for (const table of REASSIGN_TABLES) {
      const stmt = mockRecorded.find((r) => r.sql.startsWith(`UPDATE ${table} SET user_id`));
      expect(stmt.params[1]).toBe(DELETED_USER_ID);
      expect(stmt.params[1]).not.toBeNull();
    }
  });

  test('refuses to delete the sentinel account itself', async () => {
    mockUserId = DELETED_USER_ID;
    const { status, body } = await call();
    expect(status).toBe(403);
    expect(body.error).toBe('This account cannot be deleted');
    // Nothing should have been attempted at all.
    expect(mockRecorded).toHaveLength(0);
  });

  test('returns 404 when the user row is already gone', async () => {
    mockDeleteRowCount = 0;
    const { status } = await call();
    expect(status).toBe(404);
  });

  test('reports that no data changed when a foreign key still blocks', async () => {
    mockThrowOnDelete = Object.assign(
      new Error('update or delete on table "users" violates foreign key constraint'),
      { code: '23503' }
    );
    const { status, body } = await call();
    expect(status).toBe(500);
    expect(body.error).toMatch(/No data was changed/i);
  });
});
