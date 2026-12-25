// src/routes/auth.js
// ============================================================
// Authentication Routes
// ============================================================

const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { query, transaction, successResponse, errorResponse } = require('../models/db');

// The stored row, not the JWT, is what the refresh endpoint checks:
//   WHERE rt.token = $1 AND rt.expires_at > NOW()
// so a 365-day JWT backed by a 7-day row still expired in 7 days. These two
// must agree, and this is the one that decides.
const REFRESH_TOKEN_MS = 365 * 24 * 60 * 60 * 1000;   // matches REFRESH_TOKEN_TTL

const {
  authenticate,
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken
} = require('../middleware/auth');

// Sign-in provenance. Every one of these is non-fatal by construction -
// see src/services/signinLog.js - so none of them is awaited for its
// success, only for its ordering.
const {
  recordLoginEvent,
  stampSignupProvenance,
  touchLastSeen,
  describeSession,
  pruneExpiredLoginEvents,
  recordRefreshIfChanged,
} = require('../services/signinLog');

const router = express.Router();

// ── POST /api/auth/register ─────────────────────────────────

router.post('/register', async (req, res) => {
  try {
    const { name, email, password } = req.body;

    // Validation
    if (!name || !email || !password) {
      return errorResponse(res, 400, 'Name, email, and password are required');
    }

    if (password.length < 8) {
      return errorResponse(res, 400, 'Password must be at least 8 characters');
    }

    // Check if user exists
    const existingUser = await query(
      'SELECT id FROM users WHERE email = $1',
      [email.toLowerCase()]
    );

    if (existingUser.rows.length > 0) {
      return errorResponse(res, 409, 'Email already registered');
    }

    // Hash password
    const passwordHash = await bcrypt.hash(password, 12);

    // Create user
    const result = await query(
      `INSERT INTO users (name, email, password_hash)
       VALUES ($1, $2, $3)
       RETURNING id, name, email, avatar_url, created_at`,
      [name.trim(), email.toLowerCase(), passwordHash]
    );

    const user = result.rows[0];

    // Create default settings
    await query(
      'INSERT INTO user_settings (user_id) VALUES ($1)',
      [user.id]
    );

    // Generate tokens
    const accessToken = generateAccessToken(user.id);
    const refreshToken = generateRefreshToken(user.id);

    // Store refresh token
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_MS);
    await query(
      'INSERT INTO refresh_tokens (user_id, token, expires_at) VALUES ($1, $2, $3)',
      [user.id, refreshToken, expiresAt]
    );

    // Where this account came from. Stamped here, in the branch that
    // actually creates the user, so a later sign-in can never overwrite it.
    const ctx = await recordLoginEvent(req, {
      event: 'register', outcome: 'success', userId: user.id,
      email: user.email, authMethod: 'password',
    });
    await stampSignupProvenance(user.id, ctx);
    await describeSession(refreshToken, ctx);

    successResponse(res, {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        avatarUrl: user.avatar_url,
      },
      accessToken,
      refreshToken,
    }, 201);
  } catch (error) {
    console.error('Register error:', error);
    errorResponse(res, 500, 'Failed to create account');
  }
});

// ── POST /api/auth/login ────────────────────────────────────

router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return errorResponse(res, 400, 'Email and password are required');
    }

    // Find user
    const result = await query(
      'SELECT id, name, email, password_hash, avatar_url, default_store_id FROM users WHERE email = $1',
      [email.toLowerCase()]
    );

    if (result.rows.length === 0) {
      // Recorded separately from a wrong password. The RESPONSE stays
      // identical - 'Invalid email or password' - so this distinction
      // never leaks to the caller, but internally the difference between
      // "guessing addresses" and "attacking one known account" is the
      // whole signal.
      await recordLoginEvent(req, {
        event: 'login', outcome: 'failure', userId: null,
        email, authMethod: 'password', failureReason: 'no_such_account',
      });
      return errorResponse(res, 401, 'Invalid email or password');
    }

    const user = result.rows[0];

    // AN ACCOUNT WITH NO PASSWORD IS NOT AN ERROR, IT IS A WRONG ANSWER.
    //
    // bcrypt.compare(pw, null) THROWS - "Illegal arguments: string, object" -
    // so an account created through Google, which has no password_hash,
    // turned a password attempt into an unhandled throw, a 500 "Failed to
    // login", and NO login_events row at all, because the throw happens
    // before the branch that records a failure. Both admin accounts are
    // Google-only, so the console's own password form returned a 500 with no
    // trace of why.
    //
    // The response stays the generic 401. Saying "this account uses Google"
    // would confirm the address exists to anyone who asked, which is exactly
    // what the identical wording below is there to avoid. The distinction is
    // recorded internally instead, where it can be acted on.
    if (!user.password_hash) {
      await recordLoginEvent(req, {
        event: 'login', outcome: 'failure', userId: user.id,
        email: user.email, authMethod: 'password', failureReason: 'no_password_set',
      });
      return errorResponse(res, 401, 'Invalid email or password');
    }

    // Check password
    const validPassword = await bcrypt.compare(password, user.password_hash);
    if (!validPassword) {
      await recordLoginEvent(req, {
        event: 'login', outcome: 'failure', userId: user.id,
        email: user.email, authMethod: 'password', failureReason: 'wrong_password',
      });
      return errorResponse(res, 401, 'Invalid email or password');
    }

    // Generate tokens
    const accessToken = generateAccessToken(user.id);
    const refreshToken = generateRefreshToken(user.id);

    // Store refresh token
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_MS);
    await query(
      'INSERT INTO refresh_tokens (user_id, token, expires_at) VALUES ($1, $2, $3)',
      [user.id, refreshToken, expiresAt]
    );

    const ctx = await recordLoginEvent(req, {
      event: 'login', outcome: 'success', userId: user.id,
      email: user.email, authMethod: 'password',
    });
    await describeSession(refreshToken, ctx);
    await touchLastSeen(user.id);

    successResponse(res, {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        avatarUrl: user.avatar_url,
      },
      accessToken,
      refreshToken,
    });
  } catch (error) {
    console.error('Login error:', error);
    // A FAILURE THAT LEAVES NO TRACE IS THE WORST KIND.
    //
    // The null-password throw above produced a 500 and not one row, so there
    // was nothing to look at while diagnosing why an admin could not get in.
    // An attempt that died is still an attempt. Recorded on a best-effort
    // basis - recordLoginEvent swallows its own errors - and the response is
    // unchanged.
    await recordLoginEvent(req, {
      event: 'login', outcome: 'failure', userId: null,
      email: req.body?.email, authMethod: 'password', failureReason: 'server_error',
    });
    errorResponse(res, 500, 'Failed to login');
  }
});

// Our own OAuth clients. Not secrets - an OAuth client ID is public by
// design and these are already inside the shipped app bundle - but an ID
// token is only ours if its `aud` is one of them. Overridable by
// GOOGLE_CLIENT_IDS so the admin portal's web client can be added without a
// code change.
const GOOGLE_CLIENT_IDS = (process.env.GOOGLE_CLIENT_IDS
  || [
    '63836852646-g4ijkmsll72ctucdbdkud2jpm2dspku2.apps.googleusercontent.com',
    '63836852646-nptf5bh269t0fd6pbre11uf8dv7fvia7.apps.googleusercontent.com',
    '63836852646-p1oocd7dm1eg6uvmgoq9pubslu3us55r.apps.googleusercontent.com',
  ].join(','))
  .split(',').map((s) => s.trim()).filter(Boolean);

// ── POST /api/auth/google ───────────────────────────────────

router.post('/google', async (req, res) => {
  try {
    const { idToken, name, picture } = req.body;

    // A rejected Google sign-in is worth recording - a run of them is what
    // an attempt to forge tokens looks like from the inside. No email is
    // attached before the token is verified: until then nothing in the
    // request is identity, which is the whole lesson of the bypass below.
    const reject = async (status, message, failureReason, email) => {
      await recordLoginEvent(req, {
        event: 'google', outcome: 'failure', userId: null,
        email: email || null, authMethod: 'google', failureReason,
      });
      return errorResponse(res, status, message);
    };

    // ── THE TOKEN IS THE IDENTITY. THE BODY IS NOT. ──────────
    //
    // This endpoint used to take `email` and `sub` from the request body and
    // treat `idToken` as OPTIONAL - `if (idToken) { ...verify... }` - so a
    // request carrying no token at all skipped verification entirely and was
    // issued a session for whatever email it named. Worse, the verification
    // it did run caught its own failure, logged it, and FELL THROUGH to
    // issuing tokens anyway.
    //
    // Demonstrated against the live API: POSTing {email, sub} with no token
    // returned a valid access token and a year-long refresh token for an
    // existing account. Any email in the database, including an admin, by
    // anyone who could guess the address.
    //
    // So: a token is required, it is verified against Google, failure is
    // fatal rather than logged, the audience must be one of OUR clients, and
    // every identity field is taken from the VERIFIED CLAIMS rather than from
    // anything the caller sent.
    if (!idToken) {
      return reject(401, 'A Google ID token is required', 'no_token');
    }

    let claims;
    try {
      const verifyRes = await fetch(
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`,
      );
      claims = await verifyRes.json().catch(() => null);
      if (!verifyRes.ok || !claims || claims.error || claims.error_description) {
        return reject(401, 'Google rejected this sign-in', 'token_rejected_by_google');
      }
    } catch (verifyErr) {
      // CLOSED, not open. If we cannot reach Google we do not know who this
      // is, and "we could not check" must never mean "come in".
      console.error('Google token verification failed:', verifyErr.message);
      return reject(503, 'Could not verify this sign-in with Google', 'google_unreachable');
    }

    // The token must have been minted for one of our own OAuth clients.
    // Without this, an ID token issued to any other Google application would
    // pass - the email in it is genuine, it just was not issued to us.
    if (!GOOGLE_CLIENT_IDS.includes(String(claims.aud))) {
      return reject(401, 'This sign-in was not issued for Smart Cart', 'wrong_audience', claims.email);
    }
    // tokeninfo returns these as strings.
    if (String(claims.email_verified) !== 'true') {
      return reject(401, 'That Google account has no verified email', 'email_unverified', claims.email);
    }
    if (!claims.sub || !claims.email) {
      return reject(401, 'Incomplete Google sign-in', 'incomplete_claims', claims.email);
    }
    if (claims.exp && Number(claims.exp) * 1000 < Date.now()) {
      return reject(401, 'That sign-in has expired', 'token_expired', claims.email);
    }

    const email = String(claims.email).toLowerCase();
    const googleId = String(claims.sub);

    const existingUser = await query(
      `SELECT id, name, email, avatar_url, google_id, default_store_id
         FROM users WHERE google_id = $1 OR email = $2`,
      [googleId, email]
    );

    let user;
    let isNewAccount = false;
    if (existingUser.rows.length > 0) {
      user = existingUser.rows[0];
      // Update Google ID if not set
      if (!user.google_id) {
        await query(
          'UPDATE users SET google_id = $1, avatar_url = COALESCE(avatar_url, $2) WHERE id = $3',
          [googleId, picture, user.id]
        );
      }
    } else {
      // Create new user
      const result = await query(
        `INSERT INTO users (name, email, google_id, avatar_url)
         VALUES ($1, $2, $3, $4)
         RETURNING id, name, email, avatar_url`,
        [name || email.split('@')[0], email, googleId, picture]
      );
      user = result.rows[0];
      isNewAccount = true;

      // Create default settings
      await query(
        'INSERT INTO user_settings (user_id) VALUES ($1)',
        [user.id]
      );
    }

    // Generate tokens
    const accessToken = generateAccessToken(user.id);
    const refreshToken = generateRefreshToken(user.id);

    // Store refresh token
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_MS);
    await query(
      'INSERT INTO refresh_tokens (user_id, token, expires_at) VALUES ($1, $2, $3)',
      [user.id, refreshToken, expiresAt]
    );

    // 'register' when Google created the account, 'google' when it signed
    // an existing one in - so the portal can say which accounts were BORN
    // through Google rather than only that they use it.
    const ctx = await recordLoginEvent(req, {
      event: isNewAccount ? 'register' : 'google',
      outcome: 'success', userId: user.id,
      email: user.email, authMethod: 'google',
    });
    if (isNewAccount) await stampSignupProvenance(user.id, ctx);
    await describeSession(refreshToken, ctx);
    await touchLastSeen(user.id);

    successResponse(res, {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        avatarUrl: user.avatar_url,
      },
      accessToken,
      refreshToken,
    });
  } catch (error) {
    console.error('Google auth error:', error);
    await recordLoginEvent(req, {
      event: 'google', outcome: 'failure', userId: null,
      authMethod: 'google', failureReason: 'server_error',
    });
    errorResponse(res, 500, 'Failed to authenticate with Google');
  }
});



// ── POST /api/auth/refresh ──────────────────────────────────

router.post('/refresh', async (req, res) => {
  try {
    const { refreshToken } = req.body;

    if (!refreshToken) {
      return errorResponse(res, 400, 'Refresh token required');
    }

    // Verify token
    let decoded;
    try {
      decoded = verifyRefreshToken(refreshToken);
    } catch {
      return errorResponse(res, 401, 'Invalid refresh token');
    }

    // Check if token exists in database and not expired
    const result = await query(
      `SELECT rt.*, u.id, u.name, u.email, u.avatar_url 
       FROM refresh_tokens rt
       JOIN users u ON rt.user_id = u.id
       WHERE rt.token = $1 AND rt.expires_at > NOW()`,
      [refreshToken]
    );

    if (result.rows.length === 0) {
      return errorResponse(res, 401, 'Refresh token expired or invalid');
    }

    const user = result.rows[0];

    // GRACE WINDOW, NOT A HARD DELETE
    // Deleting the old token the instant a new one is issued makes one lost
    // reply a permanent logout: the server rotates, the response never lands
    // (app backgrounded, connection dropped, Render cold start mid-flight),
    // and the phone is left holding a token that no longer exists. The next
    // refresh then 401s and the shopper is signed out having done nothing.
    // Two concurrent refreshes race the same way.
    //
    // So the old token is expired SHORTLY rather than removed, which keeps it
    // usable just long enough to cover a retry. It is a deliberate, bounded
    // weakening of rotation's replay detection - a stolen token stays valid
    // for at most a minute after its legitimate use, instead of being
    // revoked instantly - and it is the usual trade on mobile, where losing
    // a response is routine rather than exceptional.
    await query(
      `UPDATE refresh_tokens
          SET expires_at = LEAST(expires_at, now() + interval '60 seconds')
        WHERE token = $1`,
      [refreshToken],
    );

    // Tokens that lapsed long ago are worth clearing out while we are here,
    // so the table does not grow without bound.
    await query('DELETE FROM refresh_tokens WHERE expires_at < now() - interval \'1 day\'');

    // Sign-in records past the retention window go the same way. Riding on
    // the refresh path means retention actually happens without a
    // scheduler - every active install reaches here regularly.
    await pruneExpiredLoginEvents();

    // Generate new tokens
    const newAccessToken = generateAccessToken(user.user_id);
    const newRefreshToken = generateRefreshToken(user.user_id);

    // Store new refresh token
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_MS);
    await query(
      'INSERT INTO refresh_tokens (user_id, token, expires_at) VALUES ($1, $2, $3)',
      [user.user_id, newRefreshToken, expiresAt]
    );

    // A refresh is the only event that recurs on its own, so it is the one
    // that keeps last_seen_at honest for an install nobody signs into again.
    // The row itself is written only when the client changed - see
    // recordRefreshIfChanged for why forty-eight a day is worth one.
    const ctx = await recordRefreshIfChanged(req, user.user_id);
    await describeSession(newRefreshToken, ctx);
    await touchLastSeen(user.user_id);

    successResponse(res, {
      accessToken: newAccessToken,
      refreshToken: newRefreshToken,
    });
  } catch (error) {
    console.error('Refresh error:', error);
    errorResponse(res, 500, 'Failed to refresh token');
  }
});

// ── POST /api/auth/logout ───────────────────────────────────

router.post('/logout', authenticate, async (req, res) => {
  try {
    const { refreshToken } = req.body;

    if (refreshToken) {
      await query('DELETE FROM refresh_tokens WHERE token = $1', [refreshToken]);
    }

    // Optionally delete all user's refresh tokens
    // await query('DELETE FROM refresh_tokens WHERE user_id = $1', [req.user.id]);

    successResponse(res, { message: 'Logged out successfully' });
  } catch (error) {
    console.error('Logout error:', error);
    errorResponse(res, 500, 'Failed to logout');
  }
});

// ── GET /api/auth/me ────────────────────────────────────────

router.get('/me', authenticate, async (req, res) => {
  try {
    // Get default store info if set
    let defaultStore = null;
    if (req.user.default_store_id) {
      const storeResult = await query(
        'SELECT id, name, address, latitude, longitude FROM stores WHERE id = $1',
        [req.user.default_store_id]
      );
      if (storeResult.rows.length > 0) {
        const s = storeResult.rows[0];
        defaultStore = { id: s.id, name: s.name, address: s.address, latitude: s.latitude, longitude: s.longitude };
      }
    }
    successResponse(res, {
      user: {
        id: req.user.id,
        name: req.user.name,
        email: req.user.email,
        avatarUrl: req.user.avatar_url,
        defaultStore,
      },
    });
  } catch (error) {
    console.error('Get profile error:', error);
    errorResponse(res, 500, 'Failed to get profile');
  }
});

// ── PUT /api/auth/profile ───────────────────────────────────

router.put('/profile', authenticate, async (req, res) => {
  try {
    const { name, avatarUrl } = req.body;

    const result = await query(
      `UPDATE users SET 
        name = COALESCE($1, name),
        avatar_url = COALESCE($2, avatar_url),
        updated_at = NOW()
       WHERE id = $3
       RETURNING id, name, email, avatar_url`,
      [name, avatarUrl, req.user.id]
    );

    const user = result.rows[0];

    successResponse(res, {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        avatarUrl: user.avatar_url,
      },
    });
  } catch (error) {
    console.error('Update profile error:', error);
    errorResponse(res, 500, 'Failed to update profile');
  }
});

// ── PUT /api/auth/default-store ──────────────────────────────────
router.put('/default-store', authenticate, async (req, res) => {
  try {
    const { storeId } = req.body;
    
    if (storeId) {
      const storeCheck = await query('SELECT id FROM stores WHERE id = $1', [storeId]);
      if (storeCheck.rows.length === 0) {
        return errorResponse(res, 404, 'Store not found');
      }
    }

    await query(
      'UPDATE users SET default_store_id = $1, updated_at = NOW() WHERE id = $2',
      [storeId || null, req.user.id]
    );

    successResponse(res, { defaultStoreId: storeId || null });
  } catch (error) {
    console.error('Set default store error:', error);
    errorResponse(res, 500, 'Failed to set default store');
  }
});

// ── POST /api/auth/forgot-password ──────────────────────────

router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return errorResponse(res, 400, 'Email is required');
    }

    // Check if user exists
    const result = await query(
      'SELECT id, email FROM users WHERE email = $1',
      [email.toLowerCase()]
    );

    // Always return success to prevent email enumeration
    if (result.rows.length === 0) {
      return successResponse(res, { message: 'If the email exists, a reset link has been sent' });
    }

    // Generate reset token (in production, send this via email)
    const resetToken = crypto.randomBytes(32).toString('hex');
    console.log('Password reset token for', email, ':', resetToken);

    // In production: send email with reset link
    // await sendResetEmail(email, resetToken);

    successResponse(res, { message: 'If the email exists, a reset link has been sent' });
  } catch (error) {
    console.error('Forgot password error:', error);
    errorResponse(res, 500, 'Failed to process request');
  }
});

// ── POST /api/auth/reset-password ───────────────────────────

router.post('/reset-password', async (req, res) => {
  try {
    const { token, newPassword } = req.body;

    if (!token || !newPassword) {
      return errorResponse(res, 400, 'Token and new password are required');
    }

    if (newPassword.length < 8) {
      return errorResponse(res, 400, 'Password must be at least 8 characters');
    }

    // In production: verify reset token from database
    // For now, just acknowledge the request
    
    successResponse(res, { message: 'Password has been reset' });
  } catch (error) {
    console.error('Reset password error:', error);
    errorResponse(res, 500, 'Failed to reset password');
  }
});

// ── PUT /api/auth/push-token ──────────────────────────────────
router.put('/push-token', authenticate, async (req, res) => {
  try {
    const { pushToken } = req.body;
    if (!pushToken) {
      return res.status(400).json({ error: 'Push token is required' });
    }
    await query(
      'UPDATE users SET push_token = $1 WHERE id = $2',
      [pushToken, req.user.id]
    );
    res.json({ success: true });
  } catch (error) {
    console.error('Save push token error:', error);
    res.status(500).json({ error: 'Failed to save push token' });
  }
});

// ── DELETE /api/auth/account ────────────────────────────────
//
// Permanent account deletion. Required by App Store Guideline 5.1.1(v)
// for any app that supports account creation.
//
// POLICY: anonymize, don't destroy. Personal data is deleted;
// crowdsourced contributions are reassigned to a reserved sentinel user
// so the community price and aisle data other shoppers rely on survives,
// no longer linked to a person.
//
// This is NOT a plain DELETE FROM users, for two reasons established by
// auditing every FK referencing users(id) — see
// src/db/migrations/2026_12_account_deletion.sql:
//
//   1. RELEASE_COLUMNS below reference users(id) with no ON DELETE clause
//      (NO ACTION). Postgres refuses to delete a user referenced by any of
//      them. They are all nullable, so they are set to NULL first.
//
//   2. REASSIGN_TABLES are NOT NULL ... ON DELETE CASCADE. Left alone, the
//      delete would destroy the user's contributions. They are reassigned
//      to the sentinel instead, which satisfies NOT NULL.
//
// Everything else is already correct by schema: 14 personal tables CASCADE
// away with the user, and scan_metrics.user_id, fraud_signals.user_id and
// market_prices_pending.scanned_by are ON DELETE SET NULL.
//
// The migration must have been run first — it creates the sentinel. If it
// has not, step 2 fails the FK check, the transaction rolls back, and
// nothing is deleted.

const DELETED_USER_ID = '00000000-0000-0000-0000-0000000000de';

// Nullable columns that reference users(id) with NO ACTION; these block the
// delete until released. Hardcoded identifiers, never user input.
const RELEASE_COLUMNS = [
  ['store_entrances',      'created_by'],
  ['store_aisles',         'created_by'],
  ['aisle_departments',    'created_by'],
  ['aisle_products',       'created_by'],
  ['layout_contributions', 'reviewed_by'],
  ['list_items',           'added_by'],
  ['recipes',              'created_by'],
  ['store_prices',         'scanned_by'],
];

// Tables whose rows must be DELETED rather than nulled, because the column
// referencing users(id) is NOT NULL. family_links joins two people; with one
// of them gone the row has no meaning, so it goes.
const DELETE_WHERE_USER = [
  ['family_links', ['inviter_id', 'invitee_id']],
];

// Crowdsourced contribution tables whose rows outlive the contributor.
const REASSIGN_TABLES = ['layout_contributions', 'store_contributions'];

router.delete('/account', authenticate, async (req, res) => {
  const userId = req.user.id;

  if (userId === DELETED_USER_ID) {
    return errorResponse(res, 403, 'This account cannot be deleted');
  }

  try {
    const anonymized = await transaction(async (client) => {
      // 1. Release the blocking references.
      for (const [table, column] of RELEASE_COLUMNS) {
        await client.query(
          `UPDATE ${table} SET ${column} = NULL WHERE ${column} = $1`,
          [userId]
        );
      }

      // 1b. Delete rows whose reference to this user is NOT NULL and so
      //     cannot be released. These are relationships, not contributions.
      for (const [table, cols] of DELETE_WHERE_USER) {
        const where = cols.map((c, i) => `${c} = $${i + 1}`).join(' OR ');
        await client.query(
          `DELETE FROM ${table} WHERE ${where}`,
          cols.map(() => userId));
      }

      // 2. Hand contributions to the sentinel so they survive the delete.
      const counts = {};
      for (const table of REASSIGN_TABLES) {
        const result = await client.query(
          `UPDATE ${table} SET user_id = $2 WHERE user_id = $1`,
          [userId, DELETED_USER_ID]
        );
        counts[table] = result.rowCount;
      }

      // 3. Delete the user. Personal tables cascade; price attribution
      //    columns are set to NULL by their own FK rules.
      const deleted = await client.query(
        'DELETE FROM users WHERE id = $1 RETURNING id',
        [userId]
      );

      if (deleted.rowCount === 0) {
        const err = new Error('User not found');
        err.notFound = true;
        throw err;
      }

      return counts;
    });

    console.log('Account deleted:', { userId, anonymized });

    successResponse(res, {
      deleted: true,
      message: 'Your account and personal data have been permanently deleted.',
      contributionsAnonymized: anonymized,
    });
  } catch (error) {
    if (error.notFound) {
      return errorResponse(res, 404, 'User not found');
    }

    console.error('Account deletion error:', error);

    // 23503 = foreign key violation: a reference we do not handle yet.
    // 23502 = not-null violation. Either means the schema has drifted from
    // the audited map; the migration's verification step names the column.
    if (error.code === '23503' || error.code === '23502') {
      return errorResponse(
        res,
        500,
        'Account could not be deleted because of a database constraint. No data was changed. Please contact support.',
        `${error.code}: ${error.message}`
      );
    }

    errorResponse(res, 500, 'Failed to delete account');
  }
});

module.exports = router;
