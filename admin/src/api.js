// admin/src/api.js
// ============================================================
// Talking to the Smart Cart API as a member of staff.
//
// WHERE THE TOKENS LIVE, AND WHY.
// The access token is held in memory only. The refresh token goes in
// sessionStorage, so a page reload survives but closing the tab signs you
// out. Not localStorage: the refresh token is good for a year, and this
// portal can promote prices into the moat and overrule findings about what
// is in people's food. A year-long credential sitting in localStorage is one
// cross-site script away from being somebody else's.
// ============================================================
const API = import.meta.env.VITE_API_URL || 'https://smart-cart-api.onrender.com';

// Sent on every request so the server can tell a sign-in from this portal
// apart from one from the mobile app or a script. Read by
// src/utils/requestContext.js. No identifier, nothing device-specific.
const CLIENT_HEADERS = { 'X-Client': 'admin-portal', 'X-App-Platform': 'web' };

const REFRESH_KEY = 'sc_admin_refresh';
let accessToken = null;

export const hasSession = () => !!sessionStorage.getItem(REFRESH_KEY);
export const getRefresh = () => sessionStorage.getItem(REFRESH_KEY);

export function signOut() {
  accessToken = null;
  sessionStorage.removeItem(REFRESH_KEY);
}

async function parse(res) {
  const text = await res.text();
  let body = {};
  try { body = text ? JSON.parse(text) : {}; } catch { body = { error: text }; }
  if (!res.ok) {
    const err = new Error(body.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return body;
}

export async function signIn(email, password) {
  const res = await fetch(`${API}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...CLIENT_HEADERS },
    body: JSON.stringify({ email, password }),
  });
  const body = await parse(res);
  const data = body.data || body;
  accessToken = data.accessToken;
  if (data.refreshToken) sessionStorage.setItem(REFRESH_KEY, data.refreshToken);
  return data;
}

/**
 * Google sign-in.
 *
 * Sends ONLY the ID token. The server derives the email and the Google
 * subject from the verified claims and ignores anything else the caller
 * says - which is the whole point of the fix that went in alongside this.
 * Sending an email here would be sending something that is not read.
 */
export async function signInWithGoogle(idToken) {
  const res = await fetch(`${API}/api/auth/google`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...CLIENT_HEADERS },
    body: JSON.stringify({ idToken }),
  });
  const body = await parse(res);
  const data = body.data || body;
  accessToken = data.accessToken;
  if (data.refreshToken) sessionStorage.setItem(REFRESH_KEY, data.refreshToken);
  return data;
}

async function refresh() {
  const token = getRefresh();
  if (!token) throw Object.assign(new Error('Signed out'), { status: 401 });
  const res = await fetch(`${API}/api/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...CLIENT_HEADERS },
    body: JSON.stringify({ refreshToken: token }),
  });
  const body = await parse(res).catch((e) => { signOut(); throw e; });
  const data = body.data || body;
  accessToken = data.accessToken;
  if (data.refreshToken) sessionStorage.setItem(REFRESH_KEY, data.refreshToken);
  return accessToken;
}

/** One request, retried once after a refresh if the access token has aged out. */
export async function call(path, { method = 'GET', body } = {}, retried = false) {
  if (!accessToken && hasSession() && !retried) await refresh();
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...CLIENT_HEADERS,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

  if (res.status === 401 && !retried && hasSession()) {
    await refresh();
    return call(path, { method, body }, true);
  }
  return parse(res);
}

/**
 * Who the SERVER thinks this session is. Behind plain `authenticate`, not
 * requireAdmin, so it still answers when the admin check has just refused -
 * which is exactly when the question matters. "Not staff" without naming the
 * account it refused is an error message that cannot be acted on.
 */
export const whoAmI = () => call('/api/auth/me');

const qs = (o) => {
  const u = new URLSearchParams();
  Object.entries(o || {}).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') u.set(k, v);
  });
  const s = u.toString();
  return s ? `?${s}` : '';
};

export const admin = {
  me: () => call('/api/admin/me'),

  // ── Catalogue ────────────────────────────────────────────
  catalogue: (params) => call(`/api/admin/catalogue${qs(params)}`),
  worklists: () => call('/api/admin/catalogue/worklists'),
  product: (barcode) => call(`/api/admin/catalogue/${encodeURIComponent(barcode)}`),
  updateProduct: (barcode, patch) =>
    call(`/api/admin/catalogue/${encodeURIComponent(barcode)}`, { method: 'PATCH', body: patch }),
  ageRestrict: (barcodes, restricted, note) =>
    call('/api/admin/catalogue/age-restrict', {
      method: 'POST', body: { barcodes, restricted, note },
    }),

  // ── Stores ───────────────────────────────────────────────
  stores: (params) => call(`/api/admin/stores${qs(params)}`),
  store: (id) => call(`/api/admin/stores/${id}`),
  updateStore: (id, patch) => call(`/api/admin/stores/${id}`, { method: 'PATCH', body: patch }),

  // ── Contributions ────────────────────────────────────────
  contributions: (params) => call(`/api/admin/contributions${qs(params)}`),
  setContributionStatus: (id, status, note) =>
    call(`/api/admin/contributions/${id}/status`, { method: 'POST', body: { status, note } }),

  // ── Markets ──────────────────────────────────────────────
  markets: () => call('/api/admin/markets'),
  marketStores: (lat, lng, miles) => call(`/api/admin/markets/stores${qs({ lat, lng, miles })}`),
  // Read-only: asks Google what is there, writes nothing.
  discover: (lat, lng, miles) => call(`/api/admin/markets/discover${qs({ lat, lng, miles })}`),
  importPlaces: (places, note) =>
    call('/api/admin/markets/import', { method: 'POST', body: { places, note } }),

  // ── Floor plans ──────────────────────────────────────────
  layout: (storeId) => call(`/api/admin/layout/${storeId}`),
  // The floor goes with the items on purpose: placements are fractions of
  // it, so saving one without the other leaves the two disagreeing.
  saveLayout: (storeId, items, floor, note) =>
    call(`/api/admin/layout/${storeId}`, { method: 'PUT', body: { items, floor, note } }),
  clearPlacement: (storeId, kind, ref) =>
    call(`/api/admin/layout/${storeId}/${kind}/${encodeURIComponent(ref)}`, { method: 'DELETE' }),

  // ── Price quarantine ─────────────────────────────────────
  pendingPrices: (reason) => call(`/api/admin/pending-prices${qs({ reason })}`),
  promotePrice: (id) => call(`/api/admin/pending-prices/${id}/promote`, { method: 'POST', body: {} }),
  rejectPrice: (id) => call(`/api/admin/pending-prices/${id}`, { method: 'DELETE' }),

  // ── Accounts ─────────────────────────────────────────────
  users: (q) => call(`/api/admin/users${qs({ q })}`),
  // Everything known about one account: how it authenticates, how it was
  // created, what has signed into it, and what shares its origin.
  userDetail: (id) => call(`/api/admin/users/${id}`),
  setRole: (id, role, note) =>
    call(`/api/admin/users/${id}/role`, { method: 'POST', body: { role, note } }),
  revokeSessions: (id) =>
    call(`/api/admin/users/${id}/revoke-sessions`, { method: 'POST', body: {} }),
  auditTrail: (limit = 50) => call(`/api/admin/users/audit/recent${qs({ limit })}`),

  stats: () => call('/api/admin/screening/stats'),
  queue: (review = 'pending', tier = null) =>
    call(`/api/admin/screening/queue?review=${encodeURIComponent(review)}`
      + (tier ? `&tier=${encodeURIComponent(tier)}` : '')),
  review: (ids, decision, note) =>
    call('/api/admin/screening/review', { method: 'POST', body: { ids, decision, note } }),
  savePanel: (barcode, panel) =>
    call('/api/admin/screening/panel', { method: 'POST', body: { barcode, panel } }),
};
