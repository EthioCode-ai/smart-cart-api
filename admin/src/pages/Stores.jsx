// admin/src/pages/Stores.jsx
// ============================================================
// 164 STORES, 7 OF WHICH WE KNOW ANYTHING ABOUT.
//
// Sorted by coverage rather than by name, because the first screen should
// tell the truth: almost every row is a place Google told us exists and
// nothing more, and the handful at the top are the business. An alphabetical
// list would bury that under a hundred smoke shops.
//
// `format_key` is editable here and is the one field with real downstream
// consequences — it decides which landmarks, departments and aisle
// conventions a store gets when somebody maps it.
// ============================================================
import React, { useCallback, useEffect, useState } from 'react';
import { admin } from '../api.js';
import { go, useRoute } from '../router.js';

const ago = (iso) => {
  if (!iso) return null;
  const days = Math.floor((Date.now() - new Date(iso)) / 86400000);
  if (days < 1) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 60) return `${days}d ago`;
  return `${Math.floor(days / 30)}mo ago`;
};

function Detail({ id, onClose, onSaved }) {
  const [d, setD] = useState(null);
  const [form, setForm] = useState({});
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    admin.store(id)
      .then((r) => {
        setD(r);
        const s = r.store;
        setForm({
          name: s.name || '', address: s.address || '', chain: s.chain || '',
          store_format: s.store_format || '', format_key: s.format_key || '',
        });
      })
      .catch((e) => setErr(e.message));
  }, [id]);

  const save = async () => {
    setBusy(true); setErr(null);
    try { await admin.updateStore(id, form); onSaved(); onClose(); }
    catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  const f = (k, label, hint) => (
    <label className="field">
      <span>{label}{hint && <em className="dim"> — {hint}</em>}</span>
      <input value={form[k] ?? ''} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
    </label>
  );

  return (
    <div className="drawer-back" onClick={onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <strong>{d?.store?.name || 'Store'}</strong>
          <button className="btn" onClick={onClose}>Close</button>
        </div>
        {err && <div className="msg err">{err}</div>}
        {!d ? <div className="empty">Loading…</div> : (
          <>
            <div className="mono-sm">{d.store.address}</div>

            <h4>Coverage</h4>
            <div className="mono-sm">
              {d.prices.length >= 100 ? '100+' : d.prices.length} priced lines shown ·{' '}
              {d.aisles.length} aisles · {d.contributions.reduce((a, c) => a + c.n, 0)} contributions
            </div>
            {d.stale?.n > 0 && (
              <div className="mono-sm" style={{ color: 'var(--warn)' }}>
                {d.stale.n} prices not confirmed in over 30 days — oldest{' '}
                {ago(d.stale.oldest)}
              </div>
            )}

            {f('name', 'Name')}
            {f('address', 'Address')}
            {f('chain', 'Chain')}
            {f('store_format', 'Format')}
            {f('format_key', 'Format key', 'decides landmarks, departments and aisle conventions')}

            {d.aisles.length > 0 && (
              <>
                <h4>Aisles</h4>
                <table className="grid">
                  <thead><tr><th>Aisle</th><th>Side</th><th>Pos</th><th>Items</th></tr></thead>
                  <tbody>
                    {d.aisles.slice(0, 40).map((a) => (
                      <tr key={a.aisle_number + (a.aisle_side || '')}>
                        <td>{a.aisle_number}</td>
                        <td>{a.aisle_side || <span className="dim">—</span>}</td>
                        <td>{a.position_index ?? <span className="dim">—</span>}</td>
                        <td>{a.items}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}

            <h4>Recent prices</h4>
            {d.prices.length === 0 ? <div className="empty">No prices here.</div> : (
              <table className="grid">
                <thead><tr><th>Item</th><th>Price</th><th>Aisle</th><th>Updated</th></tr></thead>
                <tbody>
                  {d.prices.slice(0, 25).map((p) => (
                    <tr key={p.barcode}>
                      <td>{p.name || <span className="mono-sm">{p.barcode}</span>}</td>
                      <td>${Number(p.price).toFixed(2)}</td>
                      <td>{p.aisle_number || <span className="dim">—</span>}</td>
                      <td className="mono-sm">{ago(p.updated_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            <div className="actions">
              <button className="btn primary" onClick={save} disabled={busy}>
                {busy ? 'Saving…' : 'Save'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default function Stores() {
  const { params } = useRoute();
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [open, setOpen] = useState(null);
  const [q, setQ] = useState(params.q || '');

  const load = useCallback(() => {
    setErr(null);
    admin.stores({ q: params.q, only: params.only })
      .then(setData).catch((e) => setErr(e.message));
  }, [params.q, params.only]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { setQ(params.q || ''); }, [params.q]);

  const setFilter = (patch) => go('stores', { ...params, ...patch });
  const t = data?.totals;

  return (
    <>
      <h2 className="page-h">Stores <span className="dim">{t?.total ?? ''}</span></h2>

      {t && (
        <div className="tiles">
          <div className="tile tile-plain"><b>{t.priced}</b><span>with any prices</span></div>
          <div className="tile tile-plain"><b>{t.mapped}</b><span>with a layout</span></div>
          <div className="tile tile-work"><b>{t.total - t.priced}</b>
            <span>we know nothing about</span>
            <em>name and address from Google, nothing else</em></div>
        </div>
      )}

      <div className="filters">
        <form onSubmit={(e) => { e.preventDefault(); setFilter({ q }); }} style={{ display: 'contents' }}>
          <input className="search" value={q} onChange={(e) => setQ(e.target.value)}
            placeholder="name, address or chain" />
          <button className="chip" type="submit">Search</button>
        </form>
        {['priced', 'mapped', 'empty'].map((k) => (
          <button key={k} className={`chip${params.only === k ? ' on' : ''}`}
            onClick={() => setFilter({ only: params.only === k ? '' : k })}>{k}</button>
        ))}
      </div>

      {err && <div className="msg err">{err}</div>}

      <table className="grid">
        <thead>
          <tr>
            <th>Store</th><th>Format</th><th>Prices</th><th>Last price</th>
            <th>Aisles</th><th>Landmarks</th><th>Walks</th>
          </tr>
        </thead>
        <tbody>
          {data?.stores.map((s) => (
            <tr key={s.id}>
              <td>
                <button className="linklike" onClick={() => setOpen(s.id)}>{s.name}</button>
                <div className="mono-sm">{s.address}</div>
              </td>
              <td className="mono-sm">{s.format_key || <span className="dim">—</span>}</td>
              <td>{s.prices || <span className="dim">0</span>}</td>
              <td className="mono-sm">{ago(s.last_price_at) || <span className="dim">—</span>}</td>
              <td>{s.aisles || <span className="dim">0</span>}</td>
              <td>{s.landmarks || <span className="dim">0</span>}</td>
              <td>{s.contributions || <span className="dim">0</span>}</td>
            </tr>
          ))}
          {data && data.stores.length === 0 && (
            <tr><td colSpan={7} className="empty">Nothing matches.</td></tr>
          )}
        </tbody>
      </table>

      {open && <Detail id={open} onClose={() => setOpen(null)} onSaved={load} />}
    </>
  );
}
