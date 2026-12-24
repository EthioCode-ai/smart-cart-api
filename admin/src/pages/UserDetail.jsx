// admin/src/pages/UserDetail.jsx
// ============================================================
// WHERE DID THIS ACCOUNT COME FROM?
//
// Written for a specific failure: three unrecognised accounts appeared in
// the Accounts table and there was no way to tell whether they were real
// people, a scripted tester, or forged sign-ins. Answering it took a
// hand-written query against production and a lot of inference from
// avatar URLs.
//
// So the panel puts the four things that settle that question in one
// view: how the account authenticates, how it was CREATED, what has
// signed into it since, and whether anything else shares its origin.
//
// WHAT IT REFUSES TO DO: invent a value. Every account that predates the
// provenance migration has no signup context and never will. Those render
// as "not recorded", never as a blank or a zero, because a blank reads as
// "nothing happened" when the truth is "we were not looking".
// ============================================================
import React, { useEffect, useState } from 'react';
import { admin } from '../api.js';

const when = (t) => (t ? new Date(t).toISOString().slice(0, 16).replace('T', ' ') : null);

/** A value we may simply not have. Never renders as empty. */
function Known({ value, unit }) {
  if (value === null || value === undefined || value === '') {
    return <span className="dim">not recorded</span>;
  }
  return <>{value}{unit ? <span className="dim"> {unit}</span> : null}</>;
}

/** Failures are the rows that matter; they should not look like successes. */
const outcomePill = (e) =>
  e.outcome === 'failure'
    ? <span className="pill bad">{e.failure_reason || 'failed'}</span>
    : <span className="pill ok">{e.event}</span>;

export default function UserDetail({ userId, onClose }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);

  useEffect(() => {
    let live = true;
    setData(null); setErr(null);
    admin.userDetail(userId)
      .then((d) => { if (live) setData(d); })
      .catch((e) => { if (live) setErr(e.message); });
    return () => { live = false; };
  }, [userId]);

  if (err) return <div className="msg err">{err}</div>;
  if (!data) return <div className="empty">Loading account…</div>;

  const { user, sessions, events, sharesOriginWith, exactIpCaptured } = data;
  const signupRecorded = user.signup_client || user.signup_platform || user.signup_ip_prefix;

  return (
    <div className="acct">
      <div className="acct-head">
        <div>
          <h3>{user.name || <span className="dim">unnamed</span>}</h3>
          <div className="mono-sm">{user.email}</div>
        </div>
        <button className="btn" onClick={onClose}>Close</button>
      </div>

      {/* ── Identity ─────────────────────────────────────── */}
      <h4 className="sec-h">Identity</h4>
      <dl className="kv">
        <dt>Signs in with</dt>
        <dd>
          {user.has_google && <span className="pill">Google</span>}
          {user.has_password && <span className="pill">password</span>}
          {!user.has_google && !user.has_password && <span className="dim">neither</span>}
        </dd>

        {/* The Google subject is the only durable proof that a sign-in came
            from Google at all: it is a 21-digit number Google mints per
            account, and it cannot be chosen by the person signing in. An
            account with an email that looks real but no sub did not come
            from Google. */}
        {user.has_google && (
          <>
            <dt>Google subject</dt>
            <dd className="mono-sm"><Known value={user.google_id} /></dd>
          </>
        )}

        <dt>Role</dt>
        <dd>{user.role === 'admin'
          ? <span className="pill warn">admin</span>
          : <span className="dim">user</span>}</dd>

        <dt>Created</dt>
        <dd className="mono-sm">{when(user.created_at)}</dd>

        <dt>Last seen</dt>
        <dd className="mono-sm">
          {user.last_seen_at
            ? when(user.last_seen_at)
            : <span className="dim">not recorded — no sign-in since tracking began</span>}
        </dd>
      </dl>

      {/* ── How the account was created ──────────────────── */}
      <h4 className="sec-h">How this account was created</h4>
      {!signupRecorded ? (
        <div className="empty">
          Not recorded. This account was created before sign-in provenance
          was added, so there is nothing to show and never will be.
        </div>
      ) : (
        <dl className="kv">
          <dt>Through</dt><dd><Known value={user.signup_client} /></dd>
          <dt>Platform</dt><dd><Known value={user.signup_platform} /></dd>
          <dt>App version</dt><dd><Known value={user.signup_app_version} /></dd>
          <dt>Network</dt><dd className="mono-sm"><Known value={user.signup_ip_prefix} /></dd>
        </dl>
      )}

      {/* ── Shared origin ────────────────────────────────── */}
      <h4 className="sec-h">
        Other accounts from the same network{' '}
        <span className="dim">{sharesOriginWith?.length || 0}</span>
      </h4>
      {!user.signup_ip_prefix ? (
        <div className="empty">No network recorded for this account, so there is nothing to compare.</div>
      ) : sharesOriginWith.length === 0 ? (
        <div className="empty">None. No other account has signed in from {user.signup_ip_prefix}.</div>
      ) : (
        <>
          <p className="dim sm">
            Sharing a network means sharing a /24 — up to 256 addresses, so
            typically one household, office or mobile carrier block. It is a
            reason to look, not proof of anything on its own.
          </p>
          <table className="grid">
            <thead><tr><th>Account</th><th>Created</th></tr></thead>
            <tbody>
              {sharesOriginWith.map((n) => (
                <tr key={n.id}>
                  <td>{n.name || <span className="dim">unnamed</span>}
                    <div className="mono-sm">{n.email}</div></td>
                  <td className="mono-sm">{when(n.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {/* ── Live sessions ────────────────────────────────── */}
      <h4 className="sec-h">
        Devices signed in <span className="dim">{sessions?.length || 0}</span>
      </h4>
      {sessions.length === 0 ? (
        <div className="empty">No live sessions.</div>
      ) : (
        <table className="grid">
          <thead>
            <tr><th>Device</th><th>Version</th><th>Network</th><th>Last used</th></tr>
          </thead>
          <tbody>
            {sessions.map((s) => (
              <tr key={s.id}>
                <td>
                  <Known value={s.device_model || s.platform || s.client} />
                  {s.platform && s.device_model && <div className="mono-sm">{s.platform}</div>}
                </td>
                <td className="mono-sm"><Known value={s.app_version} /></td>
                <td className="mono-sm"><Known value={s.ip_prefix} /></td>
                <td className="mono-sm">
                  {/* A session created before this change has no last_used_at;
                      fall back to when it was issued rather than show nothing. */}
                  {when(s.last_used_at) || <span className="dim">issued {when(s.created_at)}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {/* ── Sign-in history ──────────────────────────────── */}
      <h4 className="sec-h">
        Sign-in history <span className="dim">{events?.length || 0}</span>
      </h4>
      {events.length === 0 ? (
        <div className="empty">
          Nothing recorded yet. Sign-ins from before this was added are not
          backfilled — there was no record to backfill from.
        </div>
      ) : (
        <>
          <p className="dim sm">
            Repeated refreshes from an unchanged device are not listed: an
            active install refreshes roughly every 30 minutes, and a row is
            written only when the device, version or network changes.
            {exactIpCaptured
              ? ' Exact IP capture is ON for this deployment.'
              : ' Exact IPs are not captured; only the /24 network is kept.'}
          </p>
          <table className="grid">
            <thead>
              <tr>
                <th>When</th><th>What</th><th>How</th>
                <th>Device</th><th>Network</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.id}>
                  <td className="mono-sm">{when(e.created_at)}</td>
                  <td>{outcomePill(e)}</td>
                  <td className="mono-sm">
                    <Known value={e.auth_method} />
                    {e.client && <div className="dim">{e.client}</div>}
                  </td>
                  <td className="mono-sm">
                    <Known value={e.device_model || e.platform} />
                    {e.app_version && <div className="dim">v{e.app_version}</div>}
                  </td>
                  <td className="mono-sm">
                    {/* e.ip is null unless CAPTURE_SIGNIN_IP is on. */}
                    {e.ip || <Known value={e.ip_prefix} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
