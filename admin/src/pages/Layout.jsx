// admin/src/pages/Layout.jsx
// ============================================================
// THE FLOOR EDITOR.
//
// The phone version was built for one thumb standing in an aisle. This is
// built for a mouse and a whole afternoon: drag, multi-select with a rubber
// band, nudge with the arrow keys, rotate and resize from the keyboard, undo.
//
// EVERY PIECE SAYS HOW WE KNOW WHERE IT IS.
//   admin        a named person placed it            solid, bright
//   contributor  the median of what shoppers dragged  solid, dimmer
//   unplaced     nobody has ever said                 dashed, parked
// That distinction is the whole reason this model exists. A floor plan that
// renders a convention identically to a measurement is how eighteen aisles
// ended up stamped on the front wall of Store 100.
//
// UNPLACED THINGS ARE PARKED, NOT SCATTERED. They sit in a tray down the
// right-hand side until someone drags them onto the floor, because dropping
// 119 boxes in the middle of a canvas is not a starting point, it is a mess
// to clear up first.
//
// NOTHING SAVES UNTIL YOU SAY SO. An editor that writes on every drag turns
// a mis-click into a change to live data, and this floor is what a shopper's
// route is built from.
// ============================================================
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { admin } from '../api.js';
import { go, useRoute } from '../router.js';

// THE DEFAULT FLOOR, not THE floor. A store can be sized - see extend() -
// and its dimensions live on stores.floor_w / floor_h. These are what an
// unsized store draws at, which is exactly what it has always drawn at.
const DEFAULT_FLOOR = { w: 900, h: 620 };
const FLOOR_MIN = 300;
const FLOOR_MAX = 6000;
const FLOOR_STEP = 150;  // one click of "extend", in floor coordinates
const SNAP = 10;         // px from a wall before a piece sits flush

// How big each kind draws. `long` runs along the piece; size scales it.
const BOX = {
  aisle: { long: 0.30, acrossPx: 34 },
  lane: { long: 0.30, across: 0.022 },
  counter: { long: 0.26, across: 0.040 },
  section: { long: 0.20, across: 0.130 },
  landmark: { w: 70, h: 34 },
};
const DEFAULT_ORIENT = { aisle: 'vertical', lane: 'horizontal', zone: 'horizontal' };
const SIZES = [0.5, 0.7, 1, 1.4, 1.9, 2.6];

function boxOf(it, floor = DEFAULT_FLOOR) {
  const W = floorSize.w;
  const H = floorSize.h;
  if (it.kind === 'landmark') return { w: BOX.landmark.w, h: BOX.landmark.h };
  const shape = it.kind === 'zone' ? (it.shape === 'counter' ? 'counter' : 'section') : it.kind;
  const b = BOX[shape] || BOX.section;
  const k = it.size || 1;
  const vertical = (it.orientation || DEFAULT_ORIENT[it.kind] || 'horizontal') === 'vertical';
  const across = b.acrossPx || (b.across * (vertical ? W : H));
  // TWO DIMENSIONS WHEN ONE HAS BEEN SET, ONE WHEN IT HAS NOT.
  //
  // sizeAcross null is "unset", not 1, and the fallback is exactly the old
  // rule: a section is an area so it scaled both ways, everything else kept
  // its depth and only gained length. Treating null as 1 would flatten
  // every section anybody has already sized.
  const kAcross = typeof it.sizeAcross === 'number'
    ? it.sizeAcross
    : (shape === 'section' ? k : 1);
  return vertical
    ? { w: across * kAcross, h: b.long * H * k }
    : { w: b.long * W * k, h: across * kAcross };
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const median = (xs) => {
  if (!xs.length) return null;
  const a = [...xs].sort((p, q) => p - q);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};

/** "A1|A2" or "A7" -> { prefix: 'A', n: 1 }. Null for anything else. */
function aisleKey(ref) {
  const first = String(ref || '').split('|')[0].trim().toUpperCase();
  const m = first.match(/^([A-Z]*)(\d+)$/);
  return m ? { prefix: m[1], n: Number(m[2]) } : null;
}

/**
 * @param items   every item in the editor, placed and parked
 * @param target  the one being placed
 * @returns {x, y, orientation, size} or null when there is nothing to follow
 */
function snapAisle(items, target) {
  const key = aisleKey(target.ref);
  if (!key) return null;

  const placed = (items || [])
    .filter((i) => i.kind === 'aisle' && i.id !== target.id
      && typeof i.x === 'number' && typeof i.y === 'number')
    .map((i) => ({ i, k: aisleKey(i.ref) }))
    .filter((p) => p.k && p.k.prefix === key.prefix && p.k.n !== key.n)
    .sort((a, b) => a.k.n - b.k.n);

  if (placed.length < 2) return null;          // no pitch to read

  // GAPS PER NUMBERING STEP, along each axis. Dividing by the step count
  // stops a hole in the numbering reading as a double-width bay.
  const gapsAlong = (ax) => {
    const out = [];
    for (let j = 1; j < placed.length; j += 1) {
      const steps = placed[j].k.n - placed[j - 1].k.n;
      if (steps > 0) out.push(Math.abs(placed[j].i[ax] - placed[j - 1].i[ax]) / steps);
    }
    return out;
  };

  // THE RUN AXIS IS THE CONSISTENTLY-SPACED ONE, NOT THE WIDEST ONE.
  //
  // Comparing max-minus-min picks whichever axis has the biggest outlier.
  // A run along x at y = 0.5 with ONE aisle misdropped at y = 0.9 spreads
  // 0.2 in x and 0.4 in y, so the wider-spread rule calls it a vertical
  // run and snaps the next aisle into the stray's column - following the
  // mistake instead of the twenty corridors that agree.
  //
  // A real run has gaps that look alike. Scoring each axis by its median
  // gap against how much those gaps vary picks the one the aisles actually
  // march along, and one stray cannot outvote a consistent line.
  const score = (gs) => {
    const med = median(gs) || 0;
    if (med <= 0.001) return 0;                // no movement along this axis
    const dev = median(gs.map((g) => Math.abs(g - med))) || 0;
    return med / (dev + 0.001);
  };

  const gx = gapsAlong('x');
  const gy = gapsAlong('y');
  const axis = score(gx) >= score(gy) ? 'x' : 'y';
  const cross = axis === 'x' ? 'y' : 'x';

  const pitch = median((axis === 'x' ? gx : gy).filter((g) => g > 0.001));
  if (!pitch) return null;                     // every aisle on one spot

  const before = [...placed].reverse().find((p) => p.k.n < key.n);
  const after = placed.find((p) => p.k.n > key.n);

  // POSITION COMES FROM THE NUMBER, NOT FROM "AFTER THE LAST ONE".
  // Adding A4 when A3 and A5 are down puts it between them; adding A7
  // after A6 extends the run. Appending blindly would stack A4 on the end
  // and leave the operator dragging it back into a gap the numbering had
  // already identified.
  let pos;
  if (before && after) {
    const span = after.k.n - before.k.n;
    const t = (key.n - before.k.n) / span;
    pos = before.i[axis] + (after.i[axis] - before.i[axis]) * t;
  } else if (before) {
    pos = before.i[axis] + pitch * (key.n - before.k.n);
  } else {
    pos = after.i[axis] - pitch * (after.k.n - key.n);
  }

  const orientations = placed.map((p) => p.i.orientation).filter(Boolean);
  const commonest = orientations.length
    ? orientations.slice().sort((a, b) =>
      orientations.filter((o) => o === b).length - orientations.filter((o) => o === a).length)[0]
    : null;

  const sizes = placed.map((p) => p.i.size).filter((v) => typeof v === 'number');

  return {
    [axis]: clamp(pos, 0.02, 0.98),
    [cross]: clamp(median(placed.map((p) => p.i[cross])), 0.02, 0.98),
    orientation: commonest || target.orientation || null,
    size: (sizes.length ? median(sizes) : null) ?? target.size ?? null,
  };
}

export default function LayoutEditor() {
  const { params } = useRoute();
  const storeId = params.store;

  const [store, setStore] = useState(null);
  const [items, setItems] = useState([]);
  const [sel, setSel] = useState(() => new Set());
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stores, setStores] = useState(null);
  const [band, setBand] = useState(null);
  const [floorSize, setFloorSize] = useState(DEFAULT_FLOOR);
  const undo = useRef([]);
  const floor = useRef(null);
  const drag = useRef(null);
  const resizing = useRef(null);

  // ── Load ──────────────────────────────────────────────────
  useEffect(() => {
    if (storeId) return;
    admin.stores({ only: 'mapped' }).then(setStores).catch((e) => setErr(e.message));
  }, [storeId]);

  const load = useCallback(() => {
    if (!storeId) return;
    setErr(null);
    admin.layout(storeId)
      .then((d) => {
        setStore(d.store);
        setItems(d.items.map((i) => ({ ...i, id: `${i.kind}|${i.ref}` })));
        setFloorSize(d.store?.floor_w && d.store?.floor_h
          ? { w: d.store.floor_w, h: d.store.floor_h }
          : DEFAULT_FLOOR);
        setDirty(false);
        undo.current = [];
      })
      .catch((e) => setErr(e.message));
  }, [storeId]);
  useEffect(() => { load(); }, [load]);

  // ── Mutating helpers, all undoable ────────────────────────
  const commit = useCallback((fn) => {
    setItems((prev) => {
      undo.current.push(prev);
      if (undo.current.length > 60) undo.current.shift();
      return fn(prev);
    });
    setDirty(true);
  }, []);

  const patchSelected = useCallback((patch) => {
    if (!sel.size) return;
    commit((prev) => prev.map((i) => (sel.has(i.id)
      ? { ...i, ...(typeof patch === 'function' ? patch(i) : patch) }
      : i)));
  }, [sel, commit]);

  const stepSize = (dir) => patchSelected((i) => {
    const cur = i.size || 1;
    let idx = 0;
    SIZES.forEach((s, n) => { if (Math.abs(s - cur) < Math.abs(SIZES[idx] - cur)) idx = n; });
    return { size: SIZES[clamp(idx + dir, 0, SIZES.length - 1)] };
  });

  const rotate = () => patchSelected((i) => ({
    orientation: (i.orientation || DEFAULT_ORIENT[i.kind] || 'horizontal') === 'vertical'
      ? 'horizontal' : 'vertical',
  }));

  const park = () => patchSelected({ x: null, y: null, source: 'unplaced' });

  // ── Keyboard ──────────────────────────────────────────────
  useEffect(() => {
    const onKey = (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
      const nudge = e.shiftKey ? 10 : 1;
      const move = { ArrowLeft: [-nudge, 0], ArrowRight: [nudge, 0], ArrowUp: [0, -nudge], ArrowDown: [0, nudge] }[e.key];
      if (move && sel.size) {
        e.preventDefault();
        patchSelected((i) => ({
          x: clamp((i.x ?? 0.5) + move[0] / floorSize.w, 0, 1),
          y: clamp((i.y ?? 0.5) + move[1] / floorSize.h, 0, 1),
          source: 'admin',
        }));
        return;
      }
      if (e.key === 'r' && sel.size) { e.preventDefault(); rotate(); }
      if (e.key === '+' || e.key === '=') { e.preventDefault(); stepSize(1); }
      if (e.key === '-' || e.key === '_') { e.preventDefault(); stepSize(-1); }
      if (e.key === 'Escape') setSel(new Set());
      if ((e.ctrlKey || e.metaKey) && e.key === 'z') {
        e.preventDefault();
        const prev = undo.current.pop();
        if (prev) setItems(prev);
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'a') {
        e.preventDefault();
        setSel(new Set(items.filter((i) => i.x != null).map((i) => i.id)));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sel, items, patchSelected]);

  // ── Dragging ──────────────────────────────────────────────
  const onPieceDown = (e, it) => {
    e.stopPropagation();
    const next = new Set(e.shiftKey ? sel : []);
    if (e.shiftKey && sel.has(it.id)) next.delete(it.id); else next.add(it.id);
    setSel(next);
    const r = floor.current.getBoundingClientRect();
    drag.current = {
      ids: [...next],
      startX: ((e.clientX - r.left) / r.width),
      startY: ((e.clientY - r.top) / r.height),
      origin: Object.fromEntries(items.filter((i) => next.has(i.id)).map((i) => [i.id, { x: i.x ?? 0.5, y: i.y ?? 0.5 }])),
      moved: false,
    };
  };

  const onMove = (e) => {
    const r = floor.current.getBoundingClientRect();
    if (band) {
      setBand({ ...band, x2: (e.clientX - r.left) / r.width, y2: (e.clientY - r.top) / r.height });
      return;
    }
    const d = drag.current;
    if (!d) return;
    const dx = (e.clientX - r.left) / r.width - d.startX;
    const dy = (e.clientY - r.top) / r.height - d.startY;
    if (!d.moved && Math.abs(dx) * floorSize.w < 2 && Math.abs(dy) * floorSize.h < 2) return;
    d.moved = true;
    setItems((prev) => prev.map((i) => (d.origin[i.id]
      ? { ...i, x: clamp(d.origin[i.id].x + dx, 0, 1), y: clamp(d.origin[i.id].y + dy, 0, 1), source: 'admin' }
      : i)));
  };

  const onUp = () => {
    if (band) {
      const x1 = Math.min(band.x1, band.x2); const x2 = Math.max(band.x1, band.x2);
      const y1 = Math.min(band.y1, band.y2); const y2 = Math.max(band.y1, band.y2);
      const hit = items.filter((i) => i.x != null && i.x >= x1 && i.x <= x2 && i.y >= y1 && i.y <= y2);
      setSel(new Set(hit.map((i) => i.id)));
      setBand(null);
      return;
    }
    const d = drag.current;
    drag.current = null;
    if (!d || !d.moved) return;
    // Snap to a wall on release, never mid-drag: a piece that leaps while
    // the mouse is down feels broken.
    setItems((prev) => {
      undo.current.push(prev);
      return prev.map((i) => {
        if (!d.origin[i.id]) return i;
        const b = boxOf(i, floorSize);
        let px = i.x * floorSize.w - b.w / 2;
        let py = i.y * floorSize.h - b.h / 2;
        if (px <= SNAP) px = 0; else if (px >= floorSize.w - b.w - SNAP) px = floorSize.w - b.w;
        if (py <= SNAP) py = 0; else if (py >= floorSize.h - b.h - SNAP) py = floorSize.h - b.h;
        return { ...i, x: (px + b.w / 2) / floorSize.w, y: (py + b.h / 2) / floorSize.h };
      });
    });
    setDirty(true);
  };

  const onFloorDown = (e) => {
    if (e.target !== floor.current) return;
    const r = floor.current.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    setSel(new Set());
    setBand({ x1: x, y1: y, x2: x, y2: y });
  };

  // ── DRAG-RESIZE ─────────────────────────────────────────────
  //
  // Sizing was +/- through six fixed steps, and a section scaled both
  // axes together - so Produce could be bigger or smaller but never long
  // and thin. A produce wall runs the length of a side; a bakery counter
  // is square-ish. One number could not say both.
  //
  // The east handle grows the piece along itself, the south handle across
  // it, and the corner does both. Which screen axis that is depends on the
  // piece's orientation, so the handles ask boxOf rather than assuming
  // width means length.
  //
  // Multipliers, not pixels: the stored value is a scale on the kind's
  // default box, which is what keeps a plan meaningful on a phone whose
  // floor is a different number of pixels.
  const onResizeDown = (e, it, edge) => {
    e.preventDefault();
    e.stopPropagation();
    const b = boxOf(it, floorSize);
    const vertical = (it.orientation || DEFAULT_ORIENT[it.kind] || 'horizontal') === 'vertical';
    // ONE undo entry for the whole drag, not one per mouse move - which is
    // why this pushes directly instead of going through commit(). The moves
    // themselves use setItems for the same reason.
    undo.current.push(items);
    resizing.current = {
      id: it.id, edge, vertical,
      startX: e.clientX,
      startY: e.clientY,
      // The pixel size of one unit of each multiplier, so a drag converts
      // to a scale rather than to a length.
      longPx: (vertical ? b.h : b.w) / (it.size || 1),
      acrossPx: (vertical ? b.w : b.h)
        / (typeof it.sizeAcross === 'number' ? it.sizeAcross : 1),
      size0: it.size || 1,
      across0: typeof it.sizeAcross === 'number'
        ? it.sizeAcross
        : ((it.kind === 'zone' && it.shape !== 'counter') ? (it.size || 1) : 1),
    };
  };

  const onResizeMove = (e) => {
    const r = resizing.current;
    if (!r) return;
    const box = floor.current?.getBoundingClientRect();
    if (!box) return;
    // The canvas is drawn at some screen size; convert back to floor units.
    const scale = floorSize.w / box.width;
    const dLong = ((r.vertical ? e.clientY - r.startY : e.clientX - r.startX) * scale);
    const dAcross = ((r.vertical ? e.clientX - r.startX : e.clientY - r.startY) * scale);

    const next = {};
    if (r.edge !== 's') next.size = clamp(r.size0 + dLong / r.longPx, 0.3, 4);
    if (r.edge !== 'e') next.sizeAcross = clamp(r.across0 + dAcross / r.acrossPx, 0.3, 4);
    setItems((prev) => prev.map((i) => (i.id === r.id
      ? { ...i, ...next, source: 'admin' } : i)));
    setDirty(true);
  };

  const onResizeUp = () => { resizing.current = null; };

  // ── EXTENDING THE FLOOR ─────────────────────────────────────
  //
  // THE RESCALE IS THE WHOLE POINT. Placements are fractions of the floor,
  // so growing the floor without touching them drags everything toward the
  // origin: a piece at y = 0.9 of a 620-deep floor sits at 558, and after
  // the floor becomes 770 that same 0.9 is 693 - the back wall moved and
  // took the shelving with it.
  //
  // Multiplying each fraction by the ratio of old to new keeps every piece
  // where it physically was, and the new space appears at the far edge,
  // which is what "extend" means. Shrinking does the same in reverse and
  // is clamped, so a piece cannot be pushed outside the floor.
  const resize = (dw, dh) => {
    const next = {
      w: clamp(floorSize.w + dw, FLOOR_MIN, FLOOR_MAX),
      h: clamp(floorSize.h + dh, FLOOR_MIN, FLOOR_MAX),
    };
    if (next.w === floorSize.w && next.h === floorSize.h) return;
    const rx = floorSize.w / next.w;
    const ry = floorSize.h / next.h;
    commit((prev) => prev.map((i) => (i.x == null || i.y == null ? i : {
      ...i,
      // source is untouched on purpose: a piece shifting because the floor
      // grew is not the operator placing it, so a contributor's placement
      // stays a contributor's. The spread already carries it.
      x: clamp(i.x * rx, 0, 1),
      y: clamp(i.y * ry, 0, 1),
    })));
    setFloorSize(next);
    // commit() has already marked the edit dirty.
  };

  // Drop a parked item onto the floor.
  //
  // An aisle follows the run it belongs to - same line, same spacing, same
  // orientation, positioned by its number - instead of landing in the
  // middle to be dragged there by hand. Everything else still goes to the
  // centre: a department or a landmark has no run to follow, and guessing
  // one would be inventing a layout rather than reading it.
  const place = (it) => {
    const snap = it.kind === 'aisle' ? snapAisle(items, it) : null;
    const at = snap || { x: 0.5, y: 0.5 };
    commit((prev) => prev.map((i) => (i.id === it.id
      ? { ...i, ...at, source: 'admin' } : i)));
    setSel(new Set([it.id]));
    setOk(snap
      ? `${it.label} placed following the run — drag it if that is not where it sits.`
      : null);
  };

  const save = async () => {
    setBusy(true); setErr(null); setOk(null);
    try {
      // The floor travels with the placements: they are fractions of it, so
      // saving one without the other would leave the two disagreeing.
      const payload = items
        .filter((i) => i.source === 'admin' && i.x != null && i.y != null)
        .map((i) => ({
          kind: i.kind, ref: i.ref, x: Number(i.x.toFixed(4)), y: Number(i.y.toFixed(4)),
          orientation: i.orientation || null, size: i.size || null,
          sizeAcross: typeof i.sizeAcross === 'number' ? Number(i.sizeAcross.toFixed(2)) : null,
          labelTurn: i.labelTurn || null,
        }));
      const r = await admin.saveLayout(storeId, payload, floorSize);
      setOk(`${r.saved} placements saved.`);
      setDirty(false);
      load();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  const placed = useMemo(() => items.filter((i) => i.x != null && i.y != null), [items]);
  const parked = useMemo(() => items.filter((i) => i.x == null || i.y == null), [items]);

  // ── Store picker ──────────────────────────────────────────
  if (!storeId) {
    return (
      <>
        <h2 className="page-h">Floor plans</h2>
        {err && <div className="msg err">{err}</div>}
        <p className="dim" style={{ fontSize: 13, marginBottom: 14 }}>
          Pick a store. Only four have any layout at all; the rest start empty.
        </p>
        <table className="grid">
          <thead><tr><th>Store</th><th>Aisles</th><th>Landmarks</th><th>Walks</th></tr></thead>
          <tbody>
            {stores?.stores.map((s) => (
              <tr key={s.id}>
                <td>
                  <button className="linklike" onClick={() => go('layout', { store: s.id })}>
                    {s.name}
                  </button>
                  <div className="mono-sm">{s.address}</div>
                </td>
                <td>{s.aisles}</td><td>{s.landmarks}</td><td>{s.contributions}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <button className="btn" onClick={() => go('stores')}>All stores →</button>
      </>
    );
  }

  return (
    <>
      <div className="editor-top">
        <div>
          <h2 className="page-h" style={{ margin: 0 }}>
            {store?.name || 'Floor plan'}
          </h2>
          <div className="mono-sm">{store?.address}</div>
        </div>
        <div className="editor-actions">
          <button className="btn" onClick={() => go('layout')}>Change store</button>
          <button className="btn" disabled={!sel.size} onClick={rotate}>Rotate <kbd>R</kbd></button>
          <button className="btn" disabled={!sel.size} onClick={() => stepSize(-1)}>Shorter <kbd>−</kbd></button>
          <button className="btn" disabled={!sel.size} onClick={() => stepSize(1)}>Longer <kbd>+</kbd></button>
          <button className="btn" disabled={!sel.size} onClick={park}>Park</button>

          {/* THE FLOOR ITSELF. Extending rescales every placement so the
              plan does not move - the new space appears at the far edge,
              which is what extending a shop means. The readout is there
              because "wider" with no number is a guess. */}
          <span className="floor-ctl">
            <b>Floor</b>
            <button className="btn" title="Narrower"
              disabled={floorSize.w <= FLOOR_MIN}
              onClick={() => resize(-FLOOR_STEP, 0)}>&minus;W</button>
            <button className="btn" title="Wider"
              disabled={floorSize.w >= FLOOR_MAX}
              onClick={() => resize(FLOOR_STEP, 0)}>+W</button>
            <button className="btn" title="Shallower"
              disabled={floorSize.h <= FLOOR_MIN}
              onClick={() => resize(0, -FLOOR_STEP)}>&minus;D</button>
            <button className="btn" title="Deeper"
              disabled={floorSize.h >= FLOOR_MAX}
              onClick={() => resize(0, FLOOR_STEP)}>+D</button>
            <i className="mono-sm">{floorSize.w}&times;{floorSize.h}</i>
          </span>
          <button className="btn primary" disabled={!dirty || busy} onClick={save}>
            {busy ? 'Saving…' : dirty ? 'Save floor' : 'Saved'}
          </button>
        </div>
      </div>

      {err && <div className="msg err">{err}</div>}
      {ok && <div className="msg ok">{ok}</div>}

      <div className="editor">
        <div
          ref={floor}
          className="floor"
          onMouseDown={onFloorDown}
          onMouseMove={(e) => { if (resizing.current) onResizeMove(e); else onMove(e); }}
          onMouseUp={(e) => { if (resizing.current) onResizeUp(); else onUp(e); }}
          onMouseLeave={(e) => { if (resizing.current) onResizeUp(); else onUp(e); }}
          style={{ aspectRatio: `${floorSize.w} / ${floorSize.h}` }}
        >
          <span className="wall wall-back">BACK WALL</span>
          <span className="wall wall-front">FRONT — THE WAY IN</span>
          <span className="wall wall-left">LEFT</span>
          <span className="wall wall-right">RIGHT</span>

          {placed.map((it) => {
            const b = boxOf(it, floorSize);
            const isSel = sel.has(it.id);
            return (
              <div
                key={it.id}
                className={`piece p-${it.kind} s-${it.source}${isSel ? ' sel' : ''}`}
                onMouseDown={(e) => onPieceDown(e, it)}
                style={{
                  left: `${(it.x * floorSize.w - b.w / 2) / floorSize.w * 100}%`,
                  top: `${(it.y * floorSize.h - b.h / 2) / floorSize.h * 100}%`,
                  width: `${b.w / floorSize.w * 100}%`,
                  height: `${b.h / floorSize.h * 100}%`,
                }}
                title={`${it.label} · ${it.source}`}
              >
                <span>{it.label}</span>
                {/* Only on the selected piece: handles on all of them would
                    bury a busy floor under grab targets, and a stray drag
                    on an unselected box is a resize nobody asked for. */}
                {sel.has(it.id) && it.kind !== 'landmark' && (
                  <>
                    <i
                      className="rz rz-e"
                      onMouseDown={(e) => onResizeDown(e, it, 'e')}
                      title="Drag to lengthen"
                    />
                    <i
                      className="rz rz-s"
                      onMouseDown={(e) => onResizeDown(e, it, 's')}
                      title="Drag to widen"
                    />
                    <i
                      className="rz rz-se"
                      onMouseDown={(e) => onResizeDown(e, it, 'se')}
                      title="Drag to resize both ways"
                    />
                  </>
                )}
              </div>
            );
          })}

          {band && (
            <div className="band" style={{
              left: `${Math.min(band.x1, band.x2) * 100}%`,
              top: `${Math.min(band.y1, band.y2) * 100}%`,
              width: `${Math.abs(band.x2 - band.x1) * 100}%`,
              height: `${Math.abs(band.y2 - band.y1) * 100}%`,
            }} />
          )}
        </div>

        <aside className="tray">
          <h4>Not placed <span className="dim">{parked.length}</span></h4>
          <p className="dim" style={{ fontSize: 11.5, lineHeight: 1.5 }}>
            Nobody has ever said where these are. Click one to drop it on the floor.
          </p>
          {['aisle', 'zone', 'landmark'].map((k) => {
            const group = parked.filter((i) => i.kind === k);
            if (!group.length) return null;
            return (
              <div key={k} className="tray-group">
                <h5>{k === 'zone' ? 'departments' : `${k}s`} <span className="dim">{group.length}</span></h5>
                {group.map((it) => (
                  <button key={it.id} className="tray-item" onClick={() => place(it)}>
                    {it.label}
                  </button>
                ))}
              </div>
            );
          })}
          {parked.length === 0 && <div className="empty">Everything is on the floor.</div>}
        </aside>
      </div>

      <div className="foot">
        <strong>{placed.filter((i) => i.source === 'admin').length}</strong> placed by staff ·{' '}
        <strong>{placed.filter((i) => i.source === 'contributor').length}</strong> from shoppers ·{' '}
        <strong>{parked.length}</strong> never placed.
        Drag to move · shift-click or drag a box to select several · arrows nudge, shift-arrows
        move further · <kbd>R</kbd> rotate · <kbd>+</kbd>/<kbd>−</kbd> resize ·
        <kbd>Ctrl</kbd>+<kbd>Z</kbd> undo. Nothing is written until you save, and saving only
        writes the pieces you moved — a shopper's placement you never touched stays theirs.
      </div>
    </>
  );
}
