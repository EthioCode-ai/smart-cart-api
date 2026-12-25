// admin/src/pages/Dashboard.jsx
// ============================================================
// THE MARKET VIEW.
//
// Pick a market, set a radius, see every store we know about in it, coloured
// by brand and sized by how much we actually know.
//
// WHY THE RADIUS IS NOT DECORATION. Prices are regionalised: a scan is shared
// with everyone inside the zone and nobody outside it. The miles on this
// slider are the same quantity that decides who sees a price, which is why
// the coverage area is spelled out in square miles beside it.
//
// WHY MARKETS ARE A DROPDOWN AND NOT A MAP YOU PAN. 161 of our 164 stores
// arrived as Google Places cache rows from wherever the app happened to be
// opened, and panning a map that fetches from Google would mint more of
// them. Discovery is a deliberate button, never a side effect of looking.
//
// THE MAP IS OPTIONAL. Without a browser Maps key the page still works —
// the store table, the counts and the coverage are all server data. A
// dashboard that goes blank because a third-party script did not load is a
// dashboard that cannot be trusted when it matters.
// ============================================================
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { admin } from '../api.js';
import { go } from '../router.js';

const MAPS_KEY = import.meta.env.VITE_GOOGLE_MAPS_KEY || '';

// Brand colours, so a glance at the map reads as "that cluster is Walmart"
// rather than needing the legend every time.
const CHAIN_COLOUR = {
  walmart: '#0071ce',
  target: '#cc0000',
  whole_foods_market: '#00674b',
  trader_joes: '#d8352a',
  safeway: '#e01a2b',
  aldi: '#00447c',
  costco: '#005daa',
  harps_food_stores: '#e2231a',
  sprouts_farmers_market: '#6aa84f',
  grocery_outlet: '#f7931e',
  kroger: '#0f4d92',
  tom_thumb: '#d6001c',
  publix: '#2e7d32',
};
const OTHER = '#8a94a6';
const colourFor = (chain) => CHAIN_COLOUR[chain] || OTHER;

// InfoWindow content is raw HTML, and these names and addresses come from
// Google Places - third-party text we did not write. Interpolating them
// unescaped would put whatever a place is called straight into the DOM of a
// console that can promote prices and grant admin. Escaped at the boundary,
// every time, not trusted because "it is only a shop name".
function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
const pretty = (c) => (c || 'other').replace(/_/g, ' ');

let mapsPromise = null;
function loadMaps() {
  if (window.google?.maps) return Promise.resolve();
  if (mapsPromise) return mapsPromise;
  mapsPromise = new Promise((res, rej) => {
    const el = document.createElement('script');
    el.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(MAPS_KEY)}&v=weekly`;
    el.async = true;
    el.onload = res;
    el.onerror = () => rej(new Error('Google Maps did not load'));
    document.head.appendChild(el);
  });
  return mapsPromise;
}

function StoreMap({ centre, miles, stores, found }) {
  const box = useRef(null);
  const map = useRef(null);
  const drawn = useRef([]);
  // ONE InfoWindow, reused. A new one per marker leaves every previously
  // opened window on the map, so clicking across a market like NWA - 77
  // stores - would bury the map under its own popups.
  const info = useRef(null);
  const [state, setState] = useState(MAPS_KEY ? 'loading' : 'nokey');

  useEffect(() => {
    if (!MAPS_KEY) return;
    loadMaps()
      .then(() => {
        if (!box.current) return;
        map.current = new window.google.maps.Map(box.current, {
          center: centre,
          zoom: 10,
          mapTypeControl: false,
          streetViewControl: false,
          // A staff tool read at a glance: fewer labels, more contrast.
          styles: [
            { featureType: 'poi', stylers: [{ visibility: 'off' }] },
            { featureType: 'transit', stylers: [{ visibility: 'off' }] },
          ],
        });
        setState('ready');
      })
      .catch(() => setState('failed'));
  }, []);                                            // eslint-disable-line

  useEffect(() => {
    if (state !== 'ready' || !map.current) return;
    drawn.current.forEach((o) => o.setMap(null));
    drawn.current = [];
    // The open popup belongs to a marker that is about to stop existing.
    if (info.current) info.current.close();

    const g = window.google.maps;
    map.current.setCenter(centre);

    // The zone itself, drawn: the radius is a real boundary, not a filter.
    drawn.current.push(new g.Circle({
      map: map.current,
      center: centre,
      radius: miles * 1609.34,
      strokeColor: '#6aa9ff', strokeOpacity: 0.5, strokeWeight: 1,
      fillColor: '#6aa9ff', fillOpacity: 0.05,
    }));

    if (!info.current) info.current = new g.InfoWindow();

    for (const s of stores) {
      const known = s.prices > 0 || s.aisles > 0;
      const marker = new g.Marker({
        map: map.current,
        position: { lat: s.lat, lng: s.lng },
        title: `${s.name}\n${s.address}\n${s.prices} prices · ${s.aisles} aisles`,
        // A pointer is the only thing that says "this does something".
        cursor: 'pointer',
        icon: {
          path: g.SymbolPath.CIRCLE,
          // Size carries how much we know; colour carries the brand. A store
          // we know nothing about must not look like one we have mapped.
          scale: known ? 9 : 4,
          fillColor: colourFor(s.chain),
          fillOpacity: known ? 0.95 : 0.35,
          strokeColor: '#0f1115',
          strokeWeight: known ? 1.5 : 0.5,
        },
        // Only the stores we actually hold data on get a letter. Labelling
        // all 77 in a market would be unreadable, and the ones worth finding
        // at a glance are the ones there is something to open.
        label: known ? {
          text: (s.chain || '?').slice(0, 1).toUpperCase(),
          color: '#0f1115',
          fontSize: '10px',
          fontWeight: '700',
        } : undefined,
        zIndex: known ? 3 : 2,
      });

      // ── The drill-through ──
      // Identity first, then what we hold, then where to go. The buttons are
      // wired after the window opens: InfoWindow content is raw HTML, so it
      // has no React handlers of its own.
      marker.addListener('click', () => {
        info.current.setContent(`
          <div class="iw">
            <div class="iw-h">${esc(s.name)}</div>
            <div class="iw-sub">${esc([s.chain, s.store_format].filter(Boolean).join(' · ') || 'Chain not recorded')}</div>
            <div class="iw-addr">${esc(s.address || 'No address on record')}</div>
            <div class="iw-stats">
              <span><b>${s.prices}</b> prices</span>
              <span><b>${s.aisles}</b> aisles</span>
            </div>
            ${known ? '' : '<div class="iw-warn">Nothing mapped or priced here yet.</div>'}
            <div class="iw-acts">
              <button type="button" data-go="layout">Floor plan</button>
              <button type="button" data-go="stores">Open store</button>
            </div>
          </div>`);
        info.current.open({ map: map.current, anchor: marker });
        // domready fires once the content is in the DOM and is the only
        // point at which these buttons exist to bind to.
        g.event.addListenerOnce(info.current, 'domready', () => {
          document.querySelectorAll('.iw [data-go]').forEach((btn) => {
            btn.onclick = () => {
              info.current.close();
              if (btn.dataset.go === 'layout') go('layout', { store: s.id });
              else go('stores', { q: s.name });
            };
          });
        });
      });

      drawn.current.push(marker);
    }

    const span = miles / 69;
    map.current.fitBounds(new g.LatLngBounds(
      { lat: centre.lat - span, lng: centre.lng - span * 1.3 },
      { lat: centre.lat + span, lng: centre.lng + span * 1.3 },
    ));
    // Places Google knows about that we do not hold. Hollow, so they can
    // never be mistaken for a store we have data on.
    for (const f of (found || []).filter((x) => !x.known)) {
      const marker = new g.Marker({
        map: map.current,
        position: { lat: f.lat, lng: f.lng },
        title: `${f.name}\n${f.address || ''}\nFound on Google — not in our catalogue`,
        cursor: 'pointer',
        icon: {
          path: g.SymbolPath.CIRCLE,
          scale: 5,
          fillColor: '#0f1115',
          fillOpacity: 0.2,
          strokeColor: '#e8b64c',
          strokeWeight: 1.5,
        },
        zIndex: 1,
      });

      // Clickable, but with nothing to drill into - there is no store of
      // ours behind it yet. Saying that plainly beats a dead marker that
      // looks identical to the ones that do open.
      marker.addListener('click', () => {
        info.current.setContent(`
          <div class="iw">
            <div class="iw-h">${esc(f.name)}</div>
            <div class="iw-sub">Found on Google</div>
            <div class="iw-addr">${esc(f.address || 'No address returned')}</div>
            <div class="iw-warn">Not in our catalogue. Import it to start
              collecting prices and aisles.</div>
          </div>`);
        info.current.open({ map: map.current, anchor: marker });
      });

      drawn.current.push(marker);
    }
  }, [state, centre, miles, stores, found]);

  if (state === 'nokey') {
    return (
      <div className="map-placeholder">
        <strong>No map key set.</strong>
        <p>
          Set <code>VITE_GOOGLE_MAPS_KEY</code> on Vercel to a browser key with the Maps
          JavaScript API enabled and this site as an allowed referrer. Everything else on
          this page is server data and works without it.
        </p>
      </div>
    );
  }
  if (state === 'failed') {
    return (
      <div className="map-placeholder">
        <strong>Google Maps did not load.</strong>
        <p>Usually the key is missing the Maps JavaScript API, or this origin is not an
          allowed referrer. The browser console will say which.</p>
      </div>
    );
  }
  return <div ref={box} className="map" />;
}

export default function Dashboard() {
  const [markets, setMarkets] = useState(null);
  const [marketId, setMarketId] = useState(null);
  const [miles, setMiles] = useState(25);
  const [data, setData] = useState(null);
  const [work, setWork] = useState(null);
  const [screening, setScreening] = useState(null);
  const [err, setErr] = useState(null);
  const [found, setFound] = useState(null);
  const [finding, setFinding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [ok, setOk] = useState(null);

  useEffect(() => {
    Promise.all([admin.markets(), admin.worklists(), admin.stats()])
      .then(([m, w, sc]) => {
        setMarkets(m);
        setWork(w);
        setScreening(sc);
        const first = m.markets[0];
        if (first) { setMarketId(first.id); setMiles(first.radius || 25); }
      })
      .catch((e) => setErr(e.message));
  }, []);

  const market = useMemo(
    () => markets?.markets.find((m) => m.id === marketId) || null,
    [markets, marketId],
  );

  const load = useCallback(() => {
    if (!market) return;
    admin.marketStores(market.lat, market.lng, miles)
      .then(setData).catch((e) => setErr(e.message));
  }, [market, miles]);
  useEffect(() => { load(); }, [load]);

  // ── Find the stores that are actually there ───────────────
  // Runs on picking a market, because that is the question being asked. It
  // is READ-ONLY: Google is asked what is there and nothing is written. The
  // cache-on-look behaviour is exactly how 161 of our 164 stores arrived.
  const discover = useCallback(() => {
    if (!market) return;
    setFinding(true); setErr(null); setFound(null);
    admin.discover(market.lat, market.lng, Math.min(miles, 31))
      .then(setFound)
      .catch((e) => setErr(e.message))
      .finally(() => setFinding(false));
  }, [market, miles]);

  // Only on a market change, not on every nudge of the radius slider - each
  // run is three billable Places calls.
  useEffect(() => { setFound(null); if (market) discover(); }, [marketId]);  // eslint-disable-line

  const importNew = async () => {
    const list = (found?.found || []).filter((f) => !f.known);
    if (!list.length) return;
    setImporting(true); setErr(null); setOk(null);
    try {
      const r = await admin.importPlaces(list, `imported from ${market.name}`);
      setOk(`${r.added} stores added to the catalogue.`);
      load(); discover();
    } catch (e) { setErr(e.message); } finally { setImporting(false); }
  };

  const area = Math.round(Math.PI * miles * miles);
  const sum = data?.summary;
  const chains = useMemo(() => Object.entries(sum?.byChain || {})
    .sort((a, b) => b[1] - a[1]), [sum]);

  if (err) return <div className="msg err">{err}</div>;

  return (
    <>
      {/* ── Market controls ─────────────────────────────── */}
      <div className="market-bar">
        <label className="market-pick">
          <span>Select market</span>
          <select value={marketId || ''} onChange={(e) => setMarketId(e.target.value)}>
            <optgroup label="Where we have stores">
              {markets?.markets.filter((m) => m.stores > 0).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}, {m.state} — {m.stores} stores, {m.priced} priced
                </option>
              ))}
            </optgroup>
            <optgroup label="Everywhere else">
              {markets?.markets.filter((m) => m.stores === 0).map((m) => (
                <option key={m.id} value={m.id}>{m.name}, {m.state}</option>
              ))}
            </optgroup>
          </select>
        </label>

        <label className="market-radius">
          <span>Service radius: <strong>{miles} miles</strong></span>
          <input type="range" min="5" max="60" step="1"
            value={miles} onChange={(e) => setMiles(Number(e.target.value))} />
          <div className="ends"><em>5 miles</em><em>60 miles</em></div>
        </label>

        <div className="coverage">
          <span>Coverage area</span>
          <b>{area.toLocaleString()} mi²</b>
          <em>prices are shared inside this zone</em>
        </div>
      </div>

      {ok && <div className="msg ok">{ok}</div>}

      {/* ── What Google says is actually there ──────────── */}
      <div className="discover-bar">
        {finding && <span className="dim">Looking up {market?.name}…</span>}
        {!finding && found && (
          <>
            <span>
              Google finds <strong>{found.found.length}</strong> grocery and department
              stores within {found.searchedMiles} miles ·{' '}
              <strong>{found.knownCount}</strong> we already hold ·{' '}
              <strong className={found.newCount ? 'warn-t' : ''}>{found.newCount}</strong> we
              do not
            </span>
            {found.newCount > 0 && (
              <button className="btn primary" disabled={importing} onClick={importNew}>
                {importing ? 'Adding…' : `Add ${found.newCount} to the catalogue`}
              </button>
            )}
            <button className="btn" disabled={finding} onClick={discover}>Look again</button>
          </>
        )}
        {!finding && !found && (
          <>
            <span className="dim">Nothing looked up yet for this market.</span>
            <button className="btn" onClick={discover}>Find stores here</button>
          </>
        )}
        <em className="dim">
          Looking is read-only — nothing is added until you press the button.
          {miles > 31 && ' Google caps a search at 31 miles, so the lookup used 31.'}
        </em>
      </div>

      {/* ── Map ─────────────────────────────────────────── */}
      <div className="map-card">
        <div className="map-head">
          <div>
            <h3>Store coverage</h3>
            <p className="dim">Every store we hold in this market, by brand</p>
          </div>
          <div className="map-pills">
            <span className="pill">{sum?.total ?? '—'} in radius</span>
            <span className="pill warn">{sum?.priced ?? '—'} priced</span>
            <span className="pill">{sum?.mapped ?? '—'} mapped</span>
          </div>
        </div>

        <div className="map-wrap">
          {market && (
            <StoreMap
              centre={{ lat: market.lat, lng: market.lng }}
              miles={miles}
              stores={data?.stores || []}
              found={found?.found}
            />
          )}

          <div className="legend">
            <h5>Brands</h5>
            {chains.slice(0, 10).map(([c, n]) => (
              <div key={c} className="legend-row">
                <i style={{ background: colourFor(c) }} />
                <span>{pretty(c)}</span><b>{n}</b>
              </div>
            ))}
            {chains.length > 10 && <div className="dim">+{chains.length - 10} more</div>}
            <h5>How much we know</h5>
            <div className="legend-row">
              <i style={{ background: 'transparent', border: '1px solid #9aa2b1' }} />
              <span>Lettered &amp; filled = we hold data · click any store to open it</span>
            </div>
            <div className="legend-row">
              <i style={{ background: '#e6e8ec', width: 11, height: 11 }} />
              <span>priced or mapped</span>
            </div>
            <div className="legend-row">
              <i style={{ background: '#e6e8ec', opacity: 0.35 }} />
              <span>name and address only</span>
            </div>
            <div className="legend-row">
              <i style={{ background: 'transparent', border: '1.5px solid #e8b64c' }} />
              <span>on Google, not ours</span>
            </div>
          </div>

          <div className="livestats">
            <h5>This market</h5>
            <div><b>{sum?.total ?? 0}</b> stores</div>
            <div><b>{sum?.priced ?? 0}</b> with prices</div>
            <div><b>{sum?.mapped ?? 0}</b> with a layout</div>
            <div className="dimline"><b>{sum?.unknown ?? 0}</b> we know nothing about</div>
            <div className="dimline"><b>{(sum?.priceRows ?? 0).toLocaleString()}</b> price rows</div>
          </div>
        </div>
      </div>

      {/* ── Stores in this market ───────────────────────── */}
      <h2 className="page-h">Stores in radius <span className="dim">{sum?.total ?? ''}</span></h2>
      <table className="grid">
        <thead>
          <tr><th>Store</th><th>Brand</th><th>Distance</th><th>Prices</th><th>Aisles</th></tr>
        </thead>
        <tbody>
          {(data?.stores || []).slice(0, 25).map((s) => (
            <tr key={s.id}>
              <td>
                <button className="linklike" onClick={() => go('stores', { q: s.name })}>
                  {s.name}
                </button>
                <div className="mono-sm">{s.address}</div>
              </td>
              <td>
                <i className="swatch" style={{ background: colourFor(s.chain) }} />
                {pretty(s.chain)}
              </td>
              <td className="mono-sm">{s.miles} mi</td>
              <td>{s.prices || <span className="dim">0</span>}</td>
              <td>{s.aisles || <span className="dim">0</span>}</td>
            </tr>
          ))}
          {data && data.stores.length === 0 && (
            <tr><td colSpan={5} className="empty">No stores within {miles} miles.</td></tr>
          )}
        </tbody>
      </table>

      {/* ── Worklists ───────────────────────────────────── */}
      <h2 className="page-h">Needs attention</h2>
      <div className="tiles">
        <button className="tile tile-work" onClick={() => go('review')}>
          <b>{screening?.pending?.actionable ?? '—'}</b>
          <span>label findings to decide</span>
          <em>additives an agency has acted on</em>
        </button>
        <button className="tile tile-work" onClick={() => go('catalogue', { screenStatus: 'unread' })}>
          <b>{work?.labelsUnread?.toLocaleString() ?? '—'}</b>
          <span>labels never read</span>
          <em>not the same as nothing found</em>
        </button>
        <button className="tile tile-work" onClick={() => go('catalogue')}>
          <b>{work?.missingCategory ?? '—'}</b><span>uncategorised</span>
        </button>
        <button className="tile tile-work" onClick={() => go('catalogue')}>
          <b>{work?.noPriceAnywhere ?? '—'}</b><span>no price in any store</span>
        </button>
      </div>
    </>
  );
}
