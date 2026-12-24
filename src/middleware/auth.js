// src/middleware/auth.js
// ============================================================
// JWT Authentication Middleware
// ============================================================

const jwt = require('jsonwebtoken');
const { query, errorResponse } = require('../models/db');

const JWT_SECRET = process.env.JWT_SECRET || 'your-super-secret-jwt-key-change-in-production';

// ── Verify JWT Token ────────────────────────────────────────

const authenticate = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return errorResponse(res, 401, 'No token provided');
    }

    const token = authHeader.split(' ')[1];
    
    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      
      // Verify user still exists
      const result = await query(
        'SELECT id, name, email, avatar_url FROM users WHERE id = $1',
        [decoded.userId]
      );

      if (result.rows.length === 0) {
        return errorResponse(res, 401, 'User not found');
      }

      req.user = result.rows[0];
      next();
    } catch (jwtError) {
      if (jwtError.name === 'TokenExpiredError') {
        return errorResponse(res, 401, 'Token expired', { code: 'TOKEN_EXPIRED' });
      }
      return errorResponse(res, 401, 'Invalid token');
    }
  } catch (error) {
    console.error('Auth middleware error:', error);
    return errorResponse(res, 500, 'Authentication error');
  }
};

// ── Optional Auth (for public routes that benefit from user context) ─

const optionalAuth = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      req.user = null;
      return next();
    }

    const token = authHeader.split(' ')[1];
    
    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      const result = await query(
        'SELECT id, name, email, avatar_url FROM users WHERE id = $1',
        [decoded.userId]
      );
      req.user = result.rows.length > 0 ? result.rows[0] : null;
    } catch {
      req.user = null;
    }
    
    next();
  } catch (error) {
    req.user = null;
    next();
  }
};

// ── Generate Tokens ─────────────────────────────────────────

// A SESSION ENDS WHEN THE SHOPPER ENDS IT.
// The refresh token lasted 7 days, so anyone who did not open the app for a
// week was signed out having done nothing wrong - and a shopper who only
// shops fortnightly was signed out every single time. A grocery app is not a
// bank: being made to type a password in the middle of a shop is a real cost
// and the thing it buys is small.
//
// The ACCESS token stays short. It is refreshed silently and never seen, and
// keeping it short is what limits the damage if one leaks. The REFRESH token
// is what decides how long a session lives, and it now lives a year, sliding
// - every refresh issues a new one with a full year ahead of it, so an app
// opened even once a year never expires. Logging out revokes it immediately,
// which is the control that actually matters.
const ACCESS_TOKEN_TTL = '30m';
const REFRESH_TOKEN_TTL = '365d';

const generateAccessToken = (userId) => {
  return jwt.sign({ userId }, JWT_SECRET, { expiresIn: ACCESS_TOKEN_TTL });
};

const generateRefreshToken = (userId) => {
  return jwt.sign({ userId, type: 'refresh' }, JWT_SECRET, { expiresIn: REFRESH_TOKEN_TTL });
};

const verifyRefreshToken = (token) => {
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (decoded.type !== 'refresh') {
      throw new Error('Invalid token type');
    }
    return decoded;
  } catch (error) {
    throw error;
  }
};

/**
 * Staff only.
 *
 * WHY THE ROLE IS READ FROM THE DATABASE AND NOT THE TOKEN.
 * Putting it in the JWT would be faster and wrong: a token issued before a
 * revocation keeps working until it expires, and these endpoints approve
 * corrections to store layouts and overrule findings about what is in
 * somebody's food. Revoking admin has to take effect on the next request, not
 * in thirty minutes. One indexed lookup is the right price for that.
 *
 * Must always be mounted AFTER authenticate, which is what puts req.user there.
 */
const requireAdmin = async (req, res, next) => {
  try {
    if (!req.user?.id) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const r = await query('SELECT role FROM users WHERE id = $1', [req.user.id]);
    if (r.rows[0]?.role !== 'admin') {
      // Deliberately says nothing about what is behind it, and nothing about
      // whether the account exists.
      return res.status(403).json({ error: 'Not authorised' });
    }
    req.user.role = 'admin';
    return next();
  } catch (error) {
    console.error('requireAdmin error:', error);
    // A failed role lookup is a CLOSED door. Falling open here would hand the
    // portal to everybody the moment the database hiccuped.
    return res.status(503).json({ error: 'Could not verify authorisation' });
  }
};

module.exports = {
  authenticate,
  requireAdmin,
  optionalAuth,
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken,
};
