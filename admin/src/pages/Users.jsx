// admin/src/pages/Users.jsx
// ============================================================
// ACCOUNTS AND ROLES.
//
// This screen exists because granting a role meant hand-writing SQL against
// production, and that cost two rounds of confusion over which of two Google
// accounts was being signed in with. So the table shows HOW each account
// authenticates - the answer to "why does it say I am not staff" is usually
// that the browser picked the other Google identity, not that a role is
// missing.
//
// The two refusals the server enforces (not your own role, never the last
// admin) are reflected here as disabled buttons rather than left to fail on
// submit: a control that cannot work should look like it.
// ============================================================
import React, { useCallback, useEffect, useState } from 'react';
import { admin } from '../api.js';
import UserDetail from './UserDetail.jsx';

export default function Users({ me }) {
  const [rows, setRows] = useState(null);
  const [adminCount, setAdminCount] = useState(0);
  const [audit, setAudit] = useState([]);
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(null);
  const [busy, setBusy] = useState(null);
  const [openId, setOpenId] = useState(null);

  const load = useCallback(() => {
    setErr(null);
    Promise.all([admin.users(), admin.auditTrail(25)])
      .then(([u, a]) => { setRows(u.users); setAdminCount(u.adminCount); setAudit(a.entries); })
      .catch((e) => setErr(e.message));
  }, []);
  useEffect(() => { load(); }, [load]);

  const act = async (id, fn, msg) => {
    setBusy(id); setErr(null); setOk(null);
    try { await fn(); setOk(msg); load(); }
    catch (e) { setErr(e.message); }
    finally { setBusy(null); }
  };

  return (
    <>
      <h2 className="page-h">Accounts <span className="dim">{rows?.length ?? ''}</span></h2>
      {err && <div className="msg err">{err}</div>}
      {ok && <div className="msg ok">{ok}</div>}

      {openId && <UserDetail userId={openId} onClose={() => setOpenId(null)} />}

      <table className="grid">
        <thead>
          <tr>
            <th>Account</th><th>Last seen</th><th>Signs in with</th><th>Role</th>
            <th>Contributions</th><th>Lists</th><th>Sessions</th><th />
          </tr>
        </thead>
        <tbody>
          {rows?.map((u) => {
            const isMe = u.id === me?.id;
            const lastAdmin = u.role === 'admin' && adminCount <= 1;
            return (
              <tr key={u.id}>
                <td>
                  <button className="linkish" onClick={() => setOpenId(u.id)}
                    title="Where this account came from">
                    {u.name || <span className="dim">unnamed</span>}
                  </button>
                  <div className="mono-sm">{u.email}</div>
                </td>
                <td className="mono-sm">
                  {u.last_seen_at
                    ? new Date(u.last_seen_at).toISOString().slice(0, 10)
                    : <span className="dim">—</span>}
                </td>
                <td>
                  {u.has_google && <span className="pill">Google</span>}
                  {u.has_password && <span className="pill">password</span>}
                  {!u.has_google && !u.has_password && <span className="dim">neither</span>}
                </td>
                <td>
                  {u.role === 'admin'
                    ? <span className="pill warn">admin</span>
                    : <span className="dim">user</span>}
                  {isMe && <span className="dim"> (you)</span>}
                </td>
                <td>{u.contributions}</td>
                <td>{u.lists}</td>
                <td>{u.live_sessions}</td>
                <td className="row-actions">
                  {u.role === 'user' ? (
                    <button className="btn ok" disabled={busy === u.id}
                      onClick={() => act(u.id, () => admin.setRole(u.id, 'admin'), `${u.email} is now an admin.`)}>
                      Make admin
                    </button>
                  ) : (
                    <button
                      className="btn bad"
                      disabled={busy === u.id || isMe || lastAdmin}
                      title={isMe ? 'You cannot change your own role'
                        : lastAdmin ? 'This is the last admin' : ''}
                      onClick={() => act(u.id, () => admin.setRole(u.id, 'user'), `${u.email} is no longer an admin.`)}>
                      Remove admin
                    </button>
                  )}
                  {u.live_sessions > 0 && (
                    <button className="btn" disabled={busy === u.id}
                      onClick={() => act(u.id, () => admin.revokeSessions(u.id),
                        `Signed ${u.email} out everywhere.`)}>
                      Sign out
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <h2 className="page-h">What this console has changed</h2>
      {audit.length === 0 ? (
        <div className="empty">Nothing yet.</div>
      ) : (
        <table className="grid">
          <thead><tr><th>When</th><th>Who</th><th>What</th><th>Changed</th></tr></thead>
          <tbody>
            {audit.map((a) => (
              <tr key={a.id}>
                <td className="mono-sm">
                  {new Date(a.created_at).toISOString().slice(0, 16).replace('T', ' ')}
                </td>
                <td className="mono-sm">{a.actor_email || <span className="dim">—</span>}</td>
                <td>{a.action} <span className="dim">{a.target_type}</span></td>
                <td className="mono-sm">
                  {Object.entries(a.after || {}).map(([k, v]) => (
                    <div key={k}>
                      {k}: <span className="dim">{JSON.stringify((a.before || {})[k])}</span>
                      {' → '}{JSON.stringify(v)}
                    </div>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
