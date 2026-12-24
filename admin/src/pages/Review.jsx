// admin/src/pages/Review.jsx
// ============================================================
// LABEL REVIEW — lifted out of App.jsx unchanged when the portal became a
// console with more than one screen.
//
// Built around the PANEL rather than the findings: the exact ingredient text
// a match came from, with the matched wording marked in place. Confirming a
// match without seeing what it matched in is agreeing with us, not reviewing
// anything.
// ============================================================
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { admin } from '../api.js';
import { tierOf, AGENCY, PERSONAL } from '../tiers.js';

/** The panel, with every matched phrase marked in place. */
function Panel({ text, matches }) {
  const html = useMemo(() => {
    if (!text) return null;
    const needles = [...new Set((matches || []).map((m) => m.matched).filter(Boolean))]
      // Longest first, or "Red 40" eats the "Red 40 Lake" it sits inside.
      .sort((a, b) => b.length - a.length);
    if (!needles.length) return [text];

    const escaped = needles.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const re = new RegExp(`(${escaped.join('|')})`, 'gi');
    return text.split(re).map((part, i) => (
      needles.some((n) => n.toLowerCase() === part.toLowerCase())
        ? <mark key={i}>{part}</mark>
        : <React.Fragment key={i}>{part}</React.Fragment>
    ));
  }, [text, matches]);

  if (!text) {
    return (
      <div className="panel" style={{ color: 'var(--faint)' }}>
        No panel text on record. Nothing here can be reviewed against the package until
        somebody reads it.
      </div>
    );
  }
  return <div className="panel">{html}</div>;
}

function ProductCard({ product, onDecide, busy }) {
  // Neutral findings are shown but cannot be selected: they never reach a
  // shopper, so there is no decision to make about them.
  const actionable = product.findings.filter((f) => f.screen !== 'inventory');
  const neutral = product.findings.filter((f) => f.screen === 'inventory');

  const [picked, setPicked] = useState(() => new Set(actionable.map((f) => f.id)));
  const [note, setNote] = useState('');

  const toggle = (id) => setPicked((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const ids = [...picked];

  return (
    <div className="card">
      <h2>{product.name}</h2>
      <div className="brand">
        {product.brand ? `${product.brand} · ` : ''}{product.barcode}
        {product.screenStatus === 'unread' ? ' · label not read' : ''}
      </div>

      <Panel text={product.panel} matches={actionable} />
      <div className="panel-src">
        {product.panelSource
          ? `Panel source: ${product.panelSource.replace(/_/g, ' ')}`
          : 'Panel source unknown'}
        {product.gmoStatus && product.gmoStatus !== 'unknown'
          ? ` · bioengineering: ${product.gmoStatus.replace(/_/g, ' ')}`
          : ''}
        {product.gmoSourceClues?.length
          ? ` · possible GMO sources: ${product.gmoSourceClues.join(', ')}`
          : ''}
      </div>

      {actionable.map((f) => {
        const t = tierOf(f.screen);
        return (
          <label className="finding" key={f.id}>
            <input
              type="checkbox"
              checked={picked.has(f.id)}
              onChange={() => toggle(f.id)}
            />
            <div className="body">
              <div className="matched">
                {f.matched}
                {f.name && f.name.toLowerCase() !== String(f.matched).toLowerCase()
                  ? <span className="alias"> — {f.name}</span> : null}
              </div>
              <div className="tier">
                {t.label}
                {PERSONAL.includes(f.screen) ? ' · opt-in' : ''}
              </div>
              <div className="note">{f.note || t.note}</div>
              <div className="meta">
                {f.role ? `${f.role} · ` : ''}
                <a href={f.source} target="_blank" rel="noreferrer noopener">source</a>
                {f.reviewedAt
                  ? ` · ${f.review} by ${f.reviewerEmail || 'staff'}`
                  : ''}
              </div>
            </div>
          </label>
        );
      })}

      {neutral.length > 0 && (
        <div className="finding" style={{ opacity: 0.55 }}>
          <div style={{ width: 15 }} />
          <div className="body">
            <div className="matched" style={{ fontWeight: 400 }}>
              {neutral.map((f) => f.matched).join(', ')}
            </div>
            <div className="tier neutral">
              Neutral — tracked, never alerted on. No decision needed.
            </div>
          </div>
        </div>
      )}

      <div className="actions">
        <input
          className="note-input"
          placeholder="What did the package say that the text did not? (optional)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <button
          className="btn ok"
          disabled={busy || !ids.length}
          onClick={() => onDecide(ids, 'confirmed', note)}
        >
          Confirm {ids.length || ''}
        </button>
        <button
          className="btn bad"
          disabled={busy || !ids.length}
          onClick={() => onDecide(ids, 'rejected', note)}
        >
          Reject {ids.length || ''}
        </button>
      </div>
    </div>
  );
}


export default function Review() {
  const [stats, setStats] = useState(null);
  const [queue, setQueue] = useState(null);
  const [review, setReview] = useState('pending');
  const [tier, setTier] = useState(null);
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setErr(null);
    try {
      const [s, q] = await Promise.all([admin.stats(), admin.queue(review, tier)]);
      setStats(s); setQueue(q);
    } catch (e) { setErr(e.message); }
  }, [review, tier]);

  useEffect(() => { load(); }, [load]);

  const decide = async (ids, decision, note) => {
    setBusy(true); setErr(null); setOk(null);
    try {
      const r = await admin.review(ids, decision, note);
      setOk(`${r.updated} finding${r.updated === 1 ? '' : 's'} ${decision}.`);
      await load();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  const unread = stats?.products?.unread ?? 0;
  const pending = stats?.pending?.actionable ?? 0;
  const pendingNeutral = stats?.pending?.neutral ?? 0;

  return (
    <>
      <h2 className="page-h">Label review</h2>
      {err && <div className="msg err">{err}</div>}
      {ok && <div className="msg ok">{ok}</div>}

      <div className="stats">
        <div className="stat"><b>{pending}</b><span>awaiting a decision</span></div>
        <div className="stat"><b style={{ color: 'var(--faint)' }}>{pendingNeutral}</b>
          <span>neutral, no decision</span></div>
        <div className="stat"><b>{stats?.findings?.confirmed ?? 0}</b><span>confirmed</span></div>
        <div className="stat"><b>{stats?.findings?.rejected ?? 0}</b><span>rejected</span></div>
        <div className="stat"><b>{stats?.products?.read ?? 0}</b><span>labels read</span></div>
        <div className="stat"><b>{unread}</b><span>labels NOT read</span></div>
      </div>

      <div className="filters">
        {['pending', 'confirmed', 'rejected'].map((r) => (
          <button key={r} className={`chip${review === r ? ' on' : ''}`}
            onClick={() => setReview(r)}>{r}</button>
        ))}
        <span style={{ width: 12 }} />
        <button className={`chip${tier === null ? ' on' : ''}`} onClick={() => setTier(null)}>all tiers</button>
        {[...AGENCY, ...PERSONAL].map((t) => {
          const n = stats?.pendingByTier?.[t];
          if (!n && review === 'pending') return null;
          return (
            <button key={t} className={`chip${tier === t ? ' on' : ''}`} onClick={() => setTier(t)}>
              {tierOf(t).label}{n ? ` ${n}` : ''}
            </button>
          );
        })}
      </div>

      {queue && queue.products.length === 0 && (
        <div className="empty">
          Nothing {review} that needs a decision.
          {pendingNeutral > 0 && review === 'pending' && (
            <> There are <strong>{pendingNeutral}</strong> neutral findings on record,
              which never alert and need no review.</>
          )}
          {review === 'pending' && unread > 0 && (
            <> An empty queue is not a clean catalogue — <strong>{unread}</strong> products
              have never had their label read at all.</>
          )}
        </div>
      )}

      {queue?.products.map((p) => (
        <ProductCard key={p.barcode} product={p} onDecide={decide} busy={busy} />
      ))}

      <div className="foot">
        A match identifies label wording to review. It is not a finding of harm, and
        nothing here is added up into a score. Check nested ingredients, negations,
        alternative oils, ambiguous acronyms, lake colours and declarations printed
        outside the ingredient list. A rejection keeps the finding and your name on the
        decision — it never deletes it.
      </div>
    </>
  );
}
