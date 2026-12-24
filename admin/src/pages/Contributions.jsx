// admin/src/pages/Contributions.jsx
// ============================================================
// WHAT SHOPPERS MAPPED.
//
// THE HONEST FRAMING, STATED ON THE PAGE: there is no pending queue. Walks,
// scans, entrance reports and confirmations all write 'approved' the moment
// they arrive, so nothing has ever waited for a decision. Calling this an
// approval queue would be describing a workflow that does not exist.
//
// What it is instead is the record — all 89 of them — with the one operation
// that actually matters available after the fact: REJECT. A bad walk is
// already inside the consensus by the time anyone notices, so the useful
// question is not "shall we let this in" but "how do we take it out".
//
// Avi's rule is enforced server-side and repeated here: a contributor can
// never delete another's work. Only staff reject, every rejection is
// audited, and the row is kept with its new status rather than deleted — so
// "why did this store's map change" always has an answer.
// ============================================================
import React, { useCallback, useEffect, useState } from 'react';
import { admin } from '../api.js';
import { go } from '../router.js';

const TYPE_LABEL = {
  path: 'walk', scan: 'aisle scan', entrance: 'landmark',
  confirm: 'confirmation', report: 'correction report', manual: 'manual aisle',
};

export default function Contributions() {
  const [data, setData] = useState(null);
  const [status, setStatus] = useState(null);
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(null);
  const [busy, setBusy] = useState(null);
  const [open, setOpen] = useState(null);

  const load = useCallback(() => {
    setErr(null);
    admin.contributions({ status }).then(setData).catch((e) => setErr(e.message));
  }, [status]);
  useEffect(() => { load(); }, [load]);

  const setStatusOf = async (c, next) => {
    setBusy(c.id); setErr(null); setOk(null);
    try {
      const r = await admin.setContributionStatus(c.id, next);
      setOk(r.reassembleNeeded
        ? `Marked ${next}. This was a walk — the store's layout still reflects it until the next walk is submitted or you place things yourself.`
        : `Marked ${next}.`);
      load();
    } catch (e) { setErr(e.message); } finally { setBusy(null); }
  };

  const totals = (data?.counts || []).reduce((acc, c) => {
    acc[c.status] = (acc[c.status] || 0) + c.n;
    return acc;
  }, {});

  return (
    <>
      <h2 className="page-h">Contributions <span className="dim">{data?.contributions?.length ?? ''}</span></h2>

      <div className="msg" style={{ background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--dim)' }}>
        <strong style={{ color: 'var(--text)' }}>There is no pending queue.</strong>{' '}
        Walks, scans and reports are approved the moment they arrive, so nothing has ever
        waited for a decision. This is the record of all of them, with the operation that
        matters available after the fact: rejecting one that was wrong. Nothing is ever
        deleted — a rejected contribution keeps its row so the history stays answerable.
      </div>

      {err && <div className="msg err">{err}</div>}
      {ok && <div className="msg ok">{ok}</div>}

      <div className="tiles">
        <div className="tile tile-plain"><b>{totals.approved || 0}</b><span>approved</span></div>
        <div className="tile tile-plain"><b>{totals.rejected || 0}</b><span>rejected</span></div>
        <div className="tile tile-plain"><b>{totals.pending || 0}</b><span>pending</span>
          <em>nothing ever lands here yet</em></div>
        <div className="tile tile-plain"><b>{totals.flagged || 0}</b><span>flagged</span></div>
      </div>

      <div className="filters">
        <button className={`chip${status === null ? ' on' : ''}`} onClick={() => setStatus(null)}>all</button>
        {['approved', 'rejected', 'pending', 'flagged'].map((s) => (
          <button key={s} className={`chip${status === s ? ' on' : ''}`} onClick={() => setStatus(s)}>
            {s}
          </button>
        ))}
      </div>

      <table className="grid">
        <thead>
          <tr><th>What</th><th>Store</th><th>Who</th><th>When</th><th>Status</th><th /></tr>
        </thead>
        <tbody>
          {data?.contributions.map((c) => (
            <React.Fragment key={c.id}>
              <tr>
                <td>
                  <button className="linklike" onClick={() => setOpen(open === c.id ? null : c.id)}>
                    {TYPE_LABEL[c.contribution_type] || c.contribution_type}
                  </button>
                  {c.summary?.stops != null && (
                    <div className="mono-sm">{c.summary.stops} stops · {c.summary.placed} placed</div>
                  )}
                  {c.summary?.aisle && <div className="mono-sm">{c.summary.aisle}</div>}
                </td>
                <td>
                  {c.store_name
                    ? <button className="linklike" onClick={() => go('layout', { store: c.store_id })}>
                      {c.store_name}
                    </button>
                    : <span className="dim">unknown store</span>}
                </td>
                <td className="mono-sm">{c.contributor_email || <span className="dim">—</span>}</td>
                <td className="mono-sm">
                  {new Date(c.created_at).toISOString().slice(0, 10)}
                </td>
                <td>
                  {c.status === 'approved' && <span className="pill">approved</span>}
                  {c.status === 'rejected' && <span className="pill bad">rejected</span>}
                  {c.status === 'pending' && <span className="pill warn">pending</span>}
                  {c.status === 'flagged' && <span className="pill warn">flagged</span>}
                </td>
                <td className="row-actions">
                  {c.status !== 'rejected' && (
                    <button className="btn bad" disabled={busy === c.id}
                      onClick={() => setStatusOf(c, 'rejected')}>Reject</button>
                  )}
                  {c.status !== 'approved' && (
                    <button className="btn ok" disabled={busy === c.id}
                      onClick={() => setStatusOf(c, 'approved')}>Approve</button>
                  )}
                </td>
              </tr>
              {open === c.id && (
                <tr>
                  <td colSpan={6} style={{ background: 'var(--panel)' }}>
                    {c.summary?.trail ? (
                      <>
                        <div className="mono-sm" style={{ marginBottom: 4 }}>
                          {c.summary.aisles} aisles · {c.summary.zones} departments ·{' '}
                          {c.summary.landmarks} landmarks · {c.summary.placed} dragged into place
                        </div>
                        <div className="mono-sm">{c.summary.trail}
                          {c.summary.stops > 14 ? ' …' : ''}</div>
                      </>
                    ) : (
                      <div className="mono-sm">{JSON.stringify(c.summary || c.data)}</div>
                    )}
                  </td>
                </tr>
              )}
            </React.Fragment>
          ))}
          {data && data.contributions.length === 0 && (
            <tr><td colSpan={6} className="empty">Nothing with that status.</td></tr>
          )}
        </tbody>
      </table>

      <div className="foot">
        Rejecting a walk does not immediately redraw the store. The layout is rebuilt from
        approved walks when the next one is submitted — until then, place things yourself
        in <button className="linklike" onClick={() => go('layout')}>Floor plans</button>,
        which outranks anything shoppers contributed.
      </div>
    </>
  );
}
