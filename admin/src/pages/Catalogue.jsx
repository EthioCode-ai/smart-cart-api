// admin/src/pages/Catalogue.jsx
// ============================================================
// 1,361 PRODUCTS, EDITABLE.
//
// The filters are in the URL, so "unread labels" or "everything
// age-restricted" is a link an operator can keep and come back to. That is
// the difference between a tool and a thing you re-navigate every morning.
//
// SELECTION IS FOR THE ONE BULK ACTION THAT EXISTS: age-restriction, applied
// to an explicit list of barcodes a person has read. Never by pattern - a
// word-boundary alcohol search found 22 products, all 22 false positives
// (root beer, ginger ale, vodka sauce, beer-battered fish, wine glasses) and
// missed the three real wines. The tick boxes are a human reading names.
// ============================================================
import React, { useCallback, useEffect, useState } from 'react';
import { admin } from '../api.js';
import { go, useRoute } from '../router.js';

const PAGE = 50;

function Editor({ barcode, onClose, onSaved }) {
  const [data, setData] = useState(null);
  const [form, setForm] = useState({});
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    admin.product(barcode)
      .then((d) => {
        setData(d);
        const p = d.product;
        setForm({
          name: p.name || '', brand: p.brand || '', category: p.category || '',
          subcategory: p.subcategory || '', department: p.department || '',
          image_url: p.image_url || '', is_age_restricted: !!p.is_age_restricted,
        });
      })
      .catch((e) => setErr(e.message));
  }, [barcode]);

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      await admin.updateProduct(barcode, form);
      onSaved();
      onClose();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  const f = (k, label, type = 'text') => (
    <label className="field">
      <span>{label}</span>
      {type === 'checkbox' ? (
        <input type="checkbox" checked={!!form[k]}
          onChange={(e) => setForm({ ...form, [k]: e.target.checked })} />
      ) : (
        <input value={form[k] ?? ''} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
      )}
    </label>
  );

  return (
    <div className="drawer-back" onClick={onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <strong>{data?.product?.name || barcode}</strong>
          <button className="btn" onClick={onClose}>Close</button>
        </div>
        {err && <div className="msg err">{err}</div>}
        {!data ? <div className="empty">Loading…</div> : (
          <>
            <div className="mono-sm">{barcode}</div>
            {f('name', 'Name')}
            {f('brand', 'Brand')}
            {f('department', 'Department')}
            {f('category', 'Category')}
            {f('subcategory', 'Subcategory')}
            {f('image_url', 'Image URL')}
            {f('is_age_restricted', 'Age-restricted — hides it from every shopper', 'checkbox')}

            {data.findings?.length > 0 && (
              <>
                <h4>Label findings</h4>
                {data.findings.map((x, i) => (
                  <div key={i} className="mono-sm">
                    {x.screen === 'inventory' ? '· ' : '▲ '}
                    {x.matched_alias} — {x.screen} ({x.review})
                  </div>
                ))}
              </>
            )}

            {data.prices?.length > 0 && (
              <>
                <h4>Prices</h4>
                {data.prices.map((p, i) => (
                  <div key={i} className="mono-sm">
                    {p.store_name || p.store_id} · ${p.price}
                    {p.aisle_number ? ` · aisle ${p.aisle_number}` : ''}
                  </div>
                ))}
              </>
            )}

            {data.auditTrail?.length > 0 && (
              <>
                <h4>Changed here before</h4>
                {data.auditTrail.map((a, i) => (
                  <div key={i} className="mono-sm">
                    {new Date(a.created_at).toISOString().slice(0, 16).replace('T', ' ')} ·{' '}
                    {a.actor_email} · {Object.keys(a.after || {}).join(', ')}
                  </div>
                ))}
              </>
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

export default function Catalogue() {
  const { params } = useRoute();
  const [rows, setRows] = useState(null);
  const [total, setTotal] = useState(0);
  const [err, setErr] = useState(null);
  const [picked, setPicked] = useState(() => new Set());
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState(params.q || '');

  const offset = parseInt(params.offset, 10) || 0;

  const load = useCallback(() => {
    setErr(null);
    admin.catalogue({
      q: params.q, ageRestricted: params.ageRestricted,
      screenStatus: params.screenStatus, limit: PAGE, offset,
    })
      .then((d) => { setRows(d.products); setTotal(d.total); })
      .catch((e) => setErr(e.message));
  }, [params.q, params.ageRestricted, params.screenStatus, offset]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { setQ(params.q || ''); }, [params.q]);

  const setFilter = (patch) => go('catalogue', { ...params, offset: 0, ...patch });

  const toggle = (b) => setPicked((prev) => {
    const n = new Set(prev); if (n.has(b)) n.delete(b); else n.add(b); return n;
  });

  const restrict = async (value) => {
    const list = [...picked];
    if (!list.length) return;
    setBusy(true); setErr(null);
    try {
      await admin.ageRestrict(list, value, 'set from the catalogue screen');
      setPicked(new Set());
      load();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <>
      <h2 className="page-h">Catalogue <span className="dim">{total.toLocaleString()}</span></h2>

      <div className="filters">
        <form onSubmit={(e) => { e.preventDefault(); setFilter({ q }); }} style={{ display: 'contents' }}>
          <input className="search" value={q} onChange={(e) => setQ(e.target.value)}
            placeholder="name, brand or barcode" />
          <button className="chip" type="submit">Search</button>
        </form>
        {params.q && <button className="chip on" onClick={() => setFilter({ q: '' })}>clear “{params.q}” ×</button>}
        <span style={{ width: 10 }} />
        <button className={`chip${params.screenStatus === 'unread' ? ' on' : ''}`}
          onClick={() => setFilter({ screenStatus: params.screenStatus === 'unread' ? '' : 'unread' })}>
          label not read
        </button>
        <button className={`chip${params.ageRestricted === '1' ? ' on' : ''}`}
          onClick={() => setFilter({ ageRestricted: params.ageRestricted === '1' ? '' : '1' })}>
          age-restricted
        </button>
      </div>

      {err && <div className="msg err">{err}</div>}

      {picked.size > 0 && (
        <div className="bulk">
          <strong>{picked.size} selected</strong>
          <button className="btn bad" disabled={busy} onClick={() => restrict(true)}>
            Mark age-restricted
          </button>
          <button className="btn ok" disabled={busy} onClick={() => restrict(false)}>
            Remove age restriction
          </button>
          <button className="btn" onClick={() => setPicked(new Set())}>Clear</button>
          <em>Hides or reveals these for every shopper. Read the names first.</em>
        </div>
      )}

      <table className="grid">
        <thead>
          <tr>
            <th style={{ width: 28 }} />
            <th>Product</th><th>Brand</th><th>Category</th>
            <th>Label</th><th>Flags</th><th>Prices</th>
          </tr>
        </thead>
        <tbody>
          {rows?.map((p) => (
            <tr key={p.barcode} className={picked.has(p.barcode) ? 'picked' : ''}>
              <td><input type="checkbox" checked={picked.has(p.barcode)}
                onChange={() => toggle(p.barcode)} /></td>
              <td>
                <button className="linklike" onClick={() => setEditing(p.barcode)}>{p.name}</button>
                <div className="mono-sm">{p.barcode}</div>
              </td>
              <td>{p.brand || <span className="dim">—</span>}</td>
              <td>{p.category || <span className="dim">—</span>}</td>
              <td>{p.additive_screen_status === 'read'
                ? <span className="ok-t">read</span>
                : <span className="dim">not read</span>}</td>
              <td>
                {p.is_age_restricted && <span className="pill bad">18+</span>}
                {p.findings > 0 && <span className="pill warn">{p.findings}</span>}
              </td>
              <td>{p.price_count || <span className="dim">0</span>}</td>
            </tr>
          ))}
          {rows && rows.length === 0 && (
            <tr><td colSpan={7} className="empty">Nothing matches.</td></tr>
          )}
        </tbody>
      </table>

      {total > PAGE && (
        <div className="pager">
          <button className="btn" disabled={offset === 0}
            onClick={() => go('catalogue', { ...params, offset: Math.max(0, offset - PAGE) })}>
            ← Previous
          </button>
          <span className="dim">{offset + 1}–{Math.min(offset + PAGE, total)} of {total.toLocaleString()}</span>
          <button className="btn" disabled={offset + PAGE >= total}
            onClick={() => go('catalogue', { ...params, offset: offset + PAGE })}>
            Next →
          </button>
        </div>
      )}

      {editing && (
        <Editor barcode={editing} onClose={() => setEditing(null)} onSaved={load} />
      )}
    </>
  );
}
