// admin/src/App.jsx
// ============================================================
// LABEL REVIEW.
//
// The dictionary's README sets the job: "All hits are provisional. Verify OCR
// against the package including nested ingredients, negations, alternative
// oils, ambiguous acronyms, lake colors and separate declarations."
//
// So the screen is built around the PANEL, not around the findings. The exact
// text a match came from is shown with the matched wording highlighted in it,
// because confirming a match without seeing what it matched in is not a
// review - it is agreeing with us. Neutral findings are listed too, greyed and
// unselectable, so a reviewer can see everything the screener saw rather than
// a filtered version of it.
//
// Grouped by package: a reviewer holds one product and settles everything on
// it at once.
// ============================================================
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { admin, signIn, signInWithGoogle, signOut, hasSession, whoAmI } from './api.js';
import GoogleButton from './GoogleButton.jsx';
import { tierOf, AGENCY, PERSONAL } from './tiers.js';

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

export default function App() {
  const [me, setMe] = useState(null);
  const [stats, setStats] = useState(null);
  const [queue, setQueue] = useState(null);
  const [review, setReview] = useState('pending');
  const [tier, setTier] = useState(null);
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(null);
  const [busy, setBusy] = useState(false);
  const [booted, setBooted] = useState(false);

  // login form
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const load = useCallback(async () => {
    setErr(null);
    try {
      const [m, s, q] = await Promise.all([admin.me(), admin.stats(), admin.queue(review, tier)]);
      setMe(m.admin || m);
      setStats(s);
      setQueue(q);
    } catch (e) {
      if (e.status === 403) {
        // Name the account that was refused. Without it this message is
        // unactionable: you cannot tell a wrong-account problem from a
        // missing-role one, and the two have completely different fixes.
        let who = '';
        try {
          const m = await whoAmI();
          const u = m.user || m.data?.user || m;
          if (u?.email) who = ` Signed in as ${u.email}.`;
        } catch { /* the identity lookup is a nicety, not the error */ }
        setErr(`Not staff.${who} Ask an existing admin to grant the role.`);
        signOut();
        setMe(null);
      } else if (e.status === 401) {
        signOut();
        setMe(null);
      } else {
        setErr(e.message);
      }
    }
  }, [review, tier]);

  useEffect(() => {
    if (!hasSession()) { setBooted(true); return; }
    load().finally(() => setBooted(true));
  }, [load]);

  useEffect(() => { if (me) load(); }, [review, tier]);   // eslint-disable-line

  // Google first, because the admin account is Google-only and has no
  // password. Only the ID token is sent; the server reads the identity from
  // the verified claims and ignores anything else.
  const doGoogle = useCallback(async (idToken) => {
    setBusy(true); setErr(null);
    try {
      await signInWithGoogle(idToken);
      await load();
    } catch (e2) {
      setErr(e2.status === 403
        ? 'That Google account is not staff.'
        : e2.message);
    } finally {
      setBusy(false);
    }
  }, [load]);

  const doSignIn = async (e) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      await signIn(email.trim(), password);
      setPassword('');
      await load();
    } catch (e2) {
      setErr(e2.status === 401 ? 'Wrong email or password.' : e2.message);
    } finally {
      setBusy(false);
    }
  };

  const decide = async (ids, decision, note) => {
    setBusy(true); setErr(null); setOk(null);
    try {
      const r = await admin.review(ids, decision, note);
      setOk(`${r.updated} finding${r.updated === 1 ? '' : 's'} ${decision}.`);
      await load();
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };

  if (!booted) return <div className="wrap"><div className="empty">Loading…</div></div>;

  if (!me) {
    return (
      <div className="wrap">
        <form className="login" onSubmit={doSignIn}>
          <h1>Smart Cart — Admin</h1>
          <p>
            Sign in with your Smart Cart account. Staff only — everyone else gets a 403
            whatever they do here.
          </p>
          {err && <div className="msg err">{err}</div>}

          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 16 }}>
            <GoogleButton onToken={doGoogle} onError={setErr} disabled={busy} />
          </div>

          {/* Kept for accounts that do have a password. The admin account
              does not, which is why Google is above and not below. */}
          <div className="or">or sign in with a password</div>

          <input
            type="email" placeholder="Email" autoComplete="username"
            value={email} onChange={(e) => setEmail(e.target.value)} required
          />
          <input
            type="password" placeholder="Password" autoComplete="current-password"
            value={password} onChange={(e) => setPassword(e.target.value)} required
          />
          <button className="btn primary" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>
    );
  }

  const unread = stats?.products?.unread ?? 0;
  const read = stats?.products?.read ?? 0;
  // Split on purpose: "57 pending" reads as 57 decisions, and 44 of them are
  // neutral entries that will never alert and need no decision at all.
  const pending = stats?.pending?.actionable ?? 0;
  const pendingNeutral = stats?.pending?.neutral ?? 0;
  const confirmed = stats?.findings?.confirmed ?? 0;
  const rejected = stats?.findings?.rejected ?? 0;

  return (
    <div className="wrap">
      <div className="top">
        <h1>Label review</h1>
        <span className="who">
          {me.email} · <button
            className="btn"
            style={{ padding: '3px 9px', fontSize: 12 }}
            onClick={() => { signOut(); setMe(null); }}
          >Sign out</button>
        </span>
      </div>

      {err && <div className="msg err">{err}</div>}
      {ok && <div className="msg ok">{ok}</div>}

      <div className="stats">
        <div className="stat"><b>{pending}</b><span>awaiting a decision</span></div>
        <div className="stat" title="Never alert; no decision needed">
          <b style={{ color: 'var(--faint)' }}>{pendingNeutral}</b>
          <span>neutral, no decision</span>
        </div>
        <div className="stat"><b>{confirmed}</b><span>confirmed</span></div>
        <div className="stat"><b>{rejected}</b><span>rejected</span></div>
        <div className="stat"><b>{read}</b><span>labels read</span></div>
        {/* As prominent as the rest on purpose: it is the larger truth about
            the catalogue, and a reviewer should not forget it. */}
        <div className="stat"><b>{unread}</b><span>labels NOT read</span></div>
      </div>

      <div className="filters">
        {['pending', 'confirmed', 'rejected'].map((r) => (
          <button
            key={r}
            className={`chip${review === r ? ' on' : ''}`}
            onClick={() => setReview(r)}
          >{r}</button>
        ))}
        <span style={{ width: 12 }} />
        <button
          className={`chip${tier === null ? ' on' : ''}`}
          onClick={() => setTier(null)}
        >all tiers</button>
        {[...AGENCY, ...PERSONAL].map((t) => {
          const n = stats?.pendingByTier?.[t];
          if (!n && review === 'pending') return null;
          return (
            <button
              key={t}
              className={`chip${tier === t ? ' on' : ''}`}
              onClick={() => setTier(t)}
            >{tierOf(t).label}{n ? ` ${n}` : ''}</button>
          );
        })}
      </div>

      {queue && queue.products.length === 0 && (
        <div className="empty">
          Nothing {review} that needs a decision.
          {pendingNeutral > 0 && review === 'pending' && (
            <>
              {' '}There are <strong>{pendingNeutral}</strong> neutral findings on record,
              which never alert and need no review.
            </>
          )}
          {review === 'pending' && unread > 0 && (
            <>
              {' '}The queue being empty does not mean the catalogue is clean —{' '}
              <strong>{unread}</strong> products have never had their label read at all.
            </>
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
    </div>
  );
}
