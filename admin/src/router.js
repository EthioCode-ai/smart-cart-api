// admin/src/router.js
// ============================================================
// A hash router in twenty lines, and no dependency.
//
// An operator lives in this tool all day, so a page has to be linkable and
// the back button has to work - "the catalogue, filtered to unread labels"
// should be a URL you can keep. A hash route gives that without a library
// and without any server routing to get wrong; vercel.json already rewrites
// everything to index.html, and the hash never reaches the server anyway.
// ============================================================
import { useEffect, useState } from 'react';

const parse = () => {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [path, qs] = raw.split('?');
  return {
    path: path || 'dashboard',
    params: Object.fromEntries(new URLSearchParams(qs || '')),
  };
};

export function useRoute() {
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const on = () => setRoute(parse());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export function go(path, params) {
  const u = new URLSearchParams();
  Object.entries(params || {}).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') u.set(k, v);
  });
  const q = u.toString();
  window.location.hash = `#/${path}${q ? `?${q}` : ''}`;
}
