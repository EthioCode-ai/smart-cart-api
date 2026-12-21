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

module.exports = {
  authenticate,
  optionalAuth,
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken,
};
