// src/server.js
// ============================================================
// SMART CART API - Server Entry Point
// ============================================================

require('dotenv').config();
require('./instrument'); // Sentry init - MUST be before all other requires
                          // so OTel auto-instrumentation hooks express/http/pg/etc.

const Sentry = require('@sentry/node');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');

const { pool } = require('./models/db');

// Import routes
const authRoutes = require('./routes/auth');
const listsRoutes = require('./routes/lists');
const recipesRoutes = require('./routes/recipes');
const storesRoutes = require('./routes/stores');
const mealPlansRoutes = require('./routes/mealPlans');
const settingsRoutes = require('./routes/settings');
const aiRoutes = require('./routes/ai');
const dashboardRoutes = require('./routes/dashboard');
const storeLayoutRoutes = require('./routes/storeLayouts');
const productsRoutes = require('./routes/products');
const adminRoutes = require('./routes/admin');
const predictionsRoutes = require('./routes/predictions');
const recommendationsRoutes = require('./routes/recommendations');
const scanMetricsRoutes = require('./routes/scanMetrics');
const { startCleanupCron: startDriveTimeCleanup } = require('./services/driveTimeService');
const { startCategorizationWorker } = require('./services/categorizationWorker');
const { startVisionIntelWorker } = require('./services/visionIntelWorker');

const app = express();
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;

// ── Middleware ───────────────────────────────────────────────

app.use(helmet());
app.use(cors({
  origin: process.env.FRONTEND_URL || '*',
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  // EVERY HEADER OUR OWN CLIENTS SEND HAS TO BE LISTED HERE.
  //
  // This list took down the admin portal. The sign-in provenance work added
  // X-Client and X-App-Platform to the portal's requests, and those are not
  // "simple" headers - so every call began with a CORS preflight, the
  // browser compared what it wanted to send against this list, found
  // X-Client missing, and refused to send the request at all. The portal
  // showed "Failed to fetch" and the API never saw a thing, which is also
  // why login_events held no record of the failed sign-ins.
  //
  // The mobile app never noticed: React Native's fetch does not enforce
  // CORS. Only the browser-based console broke, and only on the deploy that
  // added the headers.
  //
  // Adding a client header is therefore a TWO-PLACE change. If you add one
  // to admin/src/api.js or the app's src/services/clientHeaders.js, add it
  // here in the same commit. src/server.cors.test.js asserts the two agree.
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'X-Client',
    'X-App-Platform',
    'X-App-Version',
    'X-OS-Version',
    'X-Device-Model',
  ],
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(morgan('combined'));

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 200, // limit each IP
  message: { error: 'Too many requests, please try again later' },
});
app.use('/api/', limiter);

// Stricter rate limit for auth endpoints
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { error: 'Too many authentication attempts' },
});
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);

// ── Routes ──────────────────────────────────────────────────

app.use('/api/auth', authRoutes);
app.use('/api/lists', listsRoutes);
app.use('/api/recipes', recipesRoutes);
app.use('/api/stores', storesRoutes);
app.use('/api/meal-plans', mealPlansRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/products', productsRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/store-layouts', storeLayoutRoutes);
app.use('/api/notifications', dashboardRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/predictions', predictionsRoutes);
app.use('/api/recommendations', recommendationsRoutes);
app.use('/api/scan-metrics', scanMetricsRoutes);

// ── Health Check ────────────────────────────────────────────

app.get('/', (req, res) => {
  res.json({
    service: 'Smart Cart API',
    version: '2.0.0',
    status: 'running',
    timestamp: new Date().toISOString(),
  });
});

// WHICH BUILD IS ANSWERING.
//
// Added because a deploy could not be confirmed from outside: a push
// landed, the service stayed healthy, and there was no way to tell
// whether the new code or the old code was serving. Responses are often
// deliberately identical across a change - a fix that records something
// internally looks the same from the outside - so "it returned 200" is
// not evidence that the deploy took.
//
// RENDER_GIT_COMMIT is set by Render on every build. It is null when the
// server runs anywhere else, which is the honest answer rather than a
// fabricated one. The repository is public, so the SHA reveals nothing.
//
// startedAt is here for the same question asked a different way: if the
// commit is unavailable, a changed start time still proves a restart.
const BUILD = {
  commit: process.env.RENDER_GIT_COMMIT
    ? String(process.env.RENDER_GIT_COMMIT).slice(0, 7)
    : null,
  branch: process.env.RENDER_GIT_BRANCH || null,
  startedAt: new Date().toISOString(),
};

app.get('/health', async (req, res) => {
  // Reported on BOTH paths. An unhealthy response is exactly when the
  // question "which build is this?" matters most.
  const build = { ...BUILD, uptimeSeconds: Math.round(process.uptime()) };
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'healthy', database: 'connected', build });
  } catch (error) {
    res.status(503).json({ status: 'unhealthy', database: 'disconnected', build });
  }
});

// ── 404 Handler ─────────────────────────────────────────────

app.use((req, res) => {
  res.status(404).json({ error: `Route ${req.method} ${req.path} not found` });
});

// ── Sentry Error Handler ────────────────────────────────────
// Must come AFTER all routes/404 and BEFORE the custom global error
// handler. Captures any error passed to next(err) from a route, then
// hands off to the next error middleware (our global handler) so the
// client still gets the JSON response.
if (process.env.SENTRY_DSN) {
  Sentry.setupExpressErrorHandler(app);
}

// ── Global Error Handler ────────────────────────────────────

app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({
    error: process.env.NODE_ENV === 'production'
      ? 'Internal server error'
      : err.message,
  });
});

// ── Start Server ────────────────────────────────────────────

// ONLY WHEN THIS FILE IS THE ENTRY POINT.
//
// Requiring src/server.js used to bind a port and start three background
// workers as a side effect. That made the module impossible to require -
// so /health, the error handler and the mounting of every route had to be
// tested through hand-built replicas or not at all - and it meant any
// future test or one-off script that required it would quietly start the
// SCA and VEPI workers against whatever DATABASE_URL was in scope.
//
// Safe because this file IS the entry point everywhere it runs:
// package.json has "main": "src/server.js", "start": "node src/server.js"
// and "dev": "nodemon src/server.js" - nodemon spawns node on the same
// file - and there is no Procfile, render.yaml or Dockerfile overriding
// it. Nothing in src/ or scripts/ requires it.
//
// startServer is exported too, so a test that DOES want a live server can
// ask for one explicitly rather than getting one by importing.
function startServer(port = PORT) {
  return app.listen(port, () => {
    console.log(`
  ╔══════════════════════════════════════╗
  ║   Smart Cart API v2.0               ║
  ║   Running on port ${port}              ║
  ║   Environment: ${process.env.NODE_ENV || 'development'}      ║
  ╚══════════════════════════════════════╝
    `);
    // drive_time_cache: deletes rows >30 min old, every 5 min. unref'd so
    // it never blocks shutdown. Lost-on-restart is fine — cache isn't authoritative.
    startDriveTimeCleanup();
    // SCA worker: sweeps products with category='grocery' (default) into the
    // real taxonomy. Idempotent - re-runs on the next interval if anything
    // fails. Backfill of existing rows happens naturally as the worker runs.
    startCategorizationWorker();
    // VEPI worker: vision fingerprints products with image_url that don't
    // have product_intel yet. Same idempotency pattern as SCA. Skips quietly
    // when the column doesn't exist (pre-migration safe).
    startVisionIntelWorker();
  });
}

if (require.main === module) {
  startServer();
}

// app stays the default export so existing `require('../server')` callers
// and supertest-style usage are unaffected.
module.exports = app;
module.exports.app = app;
module.exports.startServer = startServer;
