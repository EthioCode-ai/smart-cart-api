// admin/src/pages/Overview.jsx
// ============================================================
// WHAT NEEDS DOING, AND WHAT IS NOT KNOWN.
//
// Every tile is a worklist, so each one is either zero or a thing to open.
// The counts that are NOT work - how big the catalogue is - are deliberately
// smaller and at the bottom: a dashboard whose biggest number is "1,361
// products" tells an operator nothing they can act on.
//
// "Labels never read" is given the same weight as the findings. 1,326 of
// 1,361 products have never had an ingredient panel read, and a console that
// showed 13 findings without that number beside it would imply the catalogue
// had been checked and was nearly clean.
// ============================================================
import React, { useEffect, useState } from 'react';
import { admin } from '../api.js';
import { go } from '../router.js';

function Tile({ n, label, hint, onClick, tone = 'work' }) {
  const dim = n === 0 || n === undefined;
  return (
    <button
      className={`tile tile-${tone}${dim ? ' tile-dim' : ''}`}
      onClick={onClick}
      disabled={!onClick}
    >
      <b>{n === undefined ? '—' : n.toLocaleString()}</b>
      <span>{label}</span>
      {hint && <em>{hint}</em>}
    </button>
  );
}

export default function Overview() {
  const [work, setWork] = useState(null);
  const [screening, setScreening] = useState(null);
  const [users, setUsers] = useState(null);
  const [err, setErr] = useState(null);

  useEffect(() => {
    Promise.all([admin.worklists(), admin.stats(), admin.users()])
      .then(([w, s, u]) => { setWork(w); setScreening(s); setUsers(u); })
      .catch((e) => setErr(e.message));
  }, []);

  if (err) return <div className="msg err">{err}</div>;

  return (
    <>
      <h2 className="page-h">Needs attention</h2>
      <div className="tiles">
        <Tile
          n={screening?.pending?.actionable}
          label="label findings to decide"
          hint="additives an agency has acted on"
          onClick={() => go('review')}
        />
        <Tile
          n={work?.labelsUnread}
          label="labels never read"
          hint="not the same as nothing found"
          onClick={() => go('catalogue', { screenStatus: 'unread' })}
        />
        <Tile
          n={work?.barcodeLooksLikeUrl}
          label="barcodes that are URLs"
          hint="shelf-tag links used as a product key"
          onClick={() => go('catalogue', { q: 'http' })}
        />
        <Tile
          n={work?.missingCategory}
          label="uncategorised"
          hint="missing or filed under Other"
          onClick={() => go('catalogue')}
        />
        <Tile
          n={work?.missingImage}
          label="no image"
          onClick={() => go('catalogue')}
        />
        <Tile
          n={work?.noPriceAnywhere}
          label="no price in any store"
          onClick={() => go('catalogue')}
        />
      </div>

      <h2 className="page-h">The catalogue as it stands</h2>
      <div className="tiles">
        <Tile n={work?.ageRestricted} label="age-restricted" tone="plain"
          hint="hidden from browse and search"
          onClick={() => go('catalogue', { ageRestricted: '1' })} />
        <Tile n={screening?.findings?.confirmed} label="findings confirmed" tone="plain" />
        <Tile n={screening?.findings?.rejected} label="findings rejected" tone="plain" />
        <Tile n={screening?.pending?.neutral} label="neutral, never alert" tone="plain"
          hint="citric acid, gums, lecithin" />
        <Tile n={users?.users?.length} label="accounts" tone="plain"
          onClick={() => go('users')} />
        <Tile n={users?.adminCount} label="admins" tone="plain"
          onClick={() => go('users')} />
      </div>
    </>
  );
}
