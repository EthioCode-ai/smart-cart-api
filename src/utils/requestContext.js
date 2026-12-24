// src/utils/requestContext.js
// ============================================================
// Who is calling, and from where
// ============================================================
// The single place that reads identifying information off a request.
// Keeping it in one module means the privacy surface is one file to
// audit rather than a habit spread across route handlers.
//
// Everything here is best-effort and MUST NOT throw: a malformed header
// is a reason to record less, never a reason to fail a sign-in.
// ============================================================

// Exact-IP capture is opt-in. See the privacy note in
// src/db/migrations/2026_12_signin_provenance.sql for why.
const captureExactIp = () => String(process.env.CAPTURE_SIGNIN_IP) === 'true';

// Column widths from the migration. Truncating here rather than letting
// Postgres raise 22001 keeps a long or hostile header from turning into
// a failed login.
const LIMITS = {
  client: 32,
  platform: 32,
  appVersion: 32,
  osVersion: 32,
  deviceModel: 64,
  userAgent: 1024,
};

/**
 * Read a header as a clean single-line string, or null.
 *
 * Express gives an array when a header repeats; take the first. Control
 * characters are stripped so a header cannot inject newlines into logs.
 */
function header(req, name, limit) {
  const raw = req && req.headers ? req.headers[name] : undefined;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!clean) return null;
  return clean.slice(0, limit);
}

/**
 * Normalise what Express hands us into a bare address.
 *
 * `app.set('trust proxy', 1)` is set in src/server.js, so req.ip is
 * already the client rather than Render's edge. Node still reports
 * IPv4 over IPv6 as "::ffff:1.2.3.4", which is the same address.
 */
function clientIp(req) {
  const raw = req && typeof req.ip === 'string' ? req.ip : null;
  if (!raw) return null;
  const ip = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  return ip || null;
}

/**
 * Reduce an address to its network: /24 for IPv4, /48 for IPv6.
 *
 * This is the field we always keep. It answers "do these accounts share
 * an origin?" - a /24 is 256 addresses, typically one household or one
 * small office - without retaining the address that identifies a person.
 *
 * Returns null for anything that is not clearly a routable-looking
 * address, so a spoofed value is dropped rather than stored.
 */
/**
 * Expand an IPv6 address to its eight hextets, lower-cased and with
 * leading zeros stripped from each group, or null if it is not one.
 *
 * "::" may appear at most once and stands for the run of zero groups
 * needed to reach eight. Returning null rather than a best guess matters:
 * a half-parsed address stored as a /48 is a wrong claim about where
 * someone was, which is worse than recording nothing.
 */
function expandIpv6(ip) {
  const halves = ip.split('::');
  if (halves.length > 2) return null;

  const parse = (part) => (part === '' ? [] : part.split(':'));
  const left = parse(halves[0]);
  const right = halves.length === 2 ? parse(halves[1]) : [];

  const valid = (h) => /^[0-9a-fA-F]{1,4}$/.test(h);
  if (![...left, ...right].every(valid)) return null;

  let groups;
  if (halves.length === 2) {
    const fill = 8 - left.length - right.length;
    if (fill < 1) return null;              // "::" must stand for something
    groups = [...left, ...Array(fill).fill('0'), ...right];
  } else {
    if (left.length !== 8) return null;     // uncompressed must be complete
    groups = left;
  }
  // Strip leading zeros so 0db8 and db8 compare equal.
  return groups.map((h) => h.toLowerCase().replace(/^0+(?=.)/, ''));
}

function ipPrefix(ip) {
  if (!ip) return null;

  if (ip.includes(':')) {
    // IPv6: the first three hextets are the /48 site prefix.
    //
    // The address must be EXPANDED before it can be sliced. "::" stands
    // for a run of zero groups, so naive splitting turns "2001:db8::1"
    // into a prefix that is missing a hextet, and turns "::" into the
    // string "::::" - a value that is not an address at all but would
    // happily have been stored as one.
    const groups = expandIpv6(ip);
    if (!groups) return null;
    // All-zero is the unspecified address; ::1 is loopback. Neither is a
    // client, and neither says anything about where a request came from.
    if (groups.slice(0, 3).every((h) => h === '0')) return null;
    return `${groups.slice(0, 3).join(':')}::/48`;
  }

  const octets = ip.split('.');
  if (octets.length !== 4) return null;
  if (!octets.every((o) => /^\d{1,3}$/.test(o) && Number(o) <= 255)) return null;
  return `${octets.slice(0, 3).join('.')}.0/24`;
}

/**
 * Everything worth recording about the caller of this request.
 *
 * The x-app-* headers are sent by the mobile client (see its
 * src/services/api.js) and by the admin portal. Any caller that does
 * not send them - an older install, curl, a script - yields nulls,
 * which is itself informative: it says this was not our app.
 */
function requestContext(req) {
  try {
    const ip = clientIp(req);
    const userAgent = header(req, 'user-agent', LIMITS.userAgent);

    // An explicit x-client wins; otherwise infer only what is safe to
    // infer. A browser user-agent means the portal, because the mobile
    // app never presents one.
    let client = header(req, 'x-client', LIMITS.client);
    if (!client) {
      client = userAgent && /Mozilla\//.test(userAgent) ? 'admin-portal' : 'unknown';
    }

    return {
      client,
      platform: header(req, 'x-app-platform', LIMITS.platform),
      appVersion: header(req, 'x-app-version', LIMITS.appVersion),
      osVersion: header(req, 'x-os-version', LIMITS.osVersion),
      deviceModel: header(req, 'x-device-model', LIMITS.deviceModel),
      userAgent,
      ipPrefix: ipPrefix(ip),
      // Deliberately null unless the deployment opts in.
      ip: captureExactIp() ? ip : null,
    };
  } catch (err) {
    // Recording context is never worth failing a request over.
    return {
      client: 'unknown',
      platform: null,
      appVersion: null,
      osVersion: null,
      deviceModel: null,
      userAgent: null,
      ipPrefix: null,
      ip: null,
    };
  }
}

module.exports = { requestContext, ipPrefix, clientIp, captureExactIp };
