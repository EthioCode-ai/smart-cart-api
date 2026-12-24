// admin/src/pages/Prices.jsx
// ============================================================
// THE PRICE QUARANTINE.
//
// market_prices is the moat: one shared, regionalised price record that every
// shopper reads. A write that is low-confidence, or that has not been
// corroborated by a second scan, is held in market_prices_pending instead of
// going straight in — and until now nothing could look at that queue. The
// endpoints existed with no screen, so a held price just sat there.
//
// THE QUEUE IS CURRENTLY EMPTY, and that is worth saying on the screen rather
// than rendering a blank table. Empty means the validator is letting writes
// through, which is either correct or a sign MIN_CORROBORATING_SCANS is still
// at its launch setting of 1. A reviewer should know which question they are
// looking at.
//
// PROMOTING IS THE CONSEQUENTIAL ACTION: it puts a price in front of every
// shopper in a 50-mile zone. So each row shows what the zone price already is,
// and promotion is one row at a time — there is no bulk promote, on purpose.
// ============================================================
import React, { useCallback, useEffect, useState } from 'react';
import { admin } from '../api.js';

const REASONS = {
  low_confidence: 'Confidence below the write threshold',
  awaiting_corroboration: 'Waiting for a second, independent scan',
};

export default function Prices() {
  const [data, setData] = useState(null);
  const [reason, setReason] = useState(null);
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(null);
  const [busy, setBusy] = useState(null);

  const load = useCallback(() => {
    setErr(null);
    admin.pendingPrices(reason).then(setData).catch((e) => setErr(e.message));
  }, [reason]);

  useEffect(() => { load(); }, [load]);

  const act = async (id, fn, msg) => {
    setBusy(id); setErr(null); setOk(null);
    try { await fn(); setOk(msg); load(); }
    catch (e) { setErr(e.message); }
    finally { setBusy(null); }
  };

  // The endpoint returns `rows`, camelCased. Checked against the handler
  // rather than assumed - the first version of this page read snake_case
  // off a response that has never used it, and would have rendered a table
  // of blanks.
  const rows = data?.rows || [];

  return (
    <>
      <h2 className="page-h">
        Price quarantine <span className="dim">{data?.total ?? ''}</span>
      </h2>

      {err && <div className="msg err">{err}</div>}
      {ok && <div className="msg ok">{ok}</div>}

      <div className="filters">
        <button className={`chip${reason === null ? ' on' : ''}`} onClick={() => setReason(null)}>
          all
        </button>
        {Object.keys(REASONS).map((r) => (
          <button key={r} className={`chip${reason === r ? ' on' : ''}`} onClick={() => setReason(r)}>
            {r.replace(/_/g, ' ')}
          </button>
        ))}
      </div>

      {data && rows.length === 0 ? (
        <div className="empty">
          Nothing held.
          <br /><br />
          Every price write is currently going straight into the shared record. That is
          either correct, or it means corroboration is still set to accept a single scan —
          the launch setting. Worth knowing which before reading an empty queue as
          reassurance.
        </div>
      ) : (
        <table className="grid">
          <thead>
            <tr>
              <th>Item</th><th>Held price</th><th>Zone price now</th>
              <th>Confidence</th><th>Why held</th><th>Scanned</th><th />
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const zone = p.existingZonePrice;
              const delta = zone ? ((p.price - zone) / zone) * 100 : null;
              return (
                <tr key={p.id}>
                  <td>
                    {p.productName || <span className="mono-sm">{p.barcode}</span>}
                    {p.productBrand && <div className="mono-sm">{p.productBrand}</div>}
                  </td>
                  <td>${Number(p.price).toFixed(2)}</td>
                  <td>
                    {zone ? `$${Number(zone).toFixed(2)}` : <span className="dim">none yet</span>}
                    {delta !== null && Math.abs(delta) >= 1 && (
                      <div className="mono-sm" style={{ color: Math.abs(delta) > 25 ? 'var(--bad)' : 'var(--faint)' }}>
                        {delta > 0 ? '+' : ''}{delta.toFixed(0)}%
                      </div>
                    )}
                  </td>
                  <td>{p.confidence != null ? Number(p.confidence).toFixed(2) : <span className="dim">—</span>}</td>
                  <td className="mono-sm">{REASONS[p.quarantineReason] || p.quarantineReason}</td>
                  <td className="mono-sm">
                    {p.createdAt ? new Date(p.createdAt).toISOString().slice(0, 10) : ''}
                    {p.source ? ` · ${p.source}` : ''}
                  </td>
                  <td className="row-actions">
                    <button className="btn ok" disabled={busy === p.id}
                      onClick={() => act(p.id, () => admin.promotePrice(p.id),
                        'Promoted into the shared record.')}>
                      Promote
                    </button>
                    <button className="btn bad" disabled={busy === p.id}
                      onClick={() => act(p.id, () => admin.rejectPrice(p.id), 'Rejected.')}>
                      Reject
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      <div className="foot">
        Promoting writes this price into the shared, regionalised record — every shopper
        within the zone reads it. There is deliberately no bulk promote. The percentage
        beside the zone price is how far this write would move it.
      </div>
    </>
  );
}
