// admin/src/App.jsx
// ============================================================
// THE CONSOLE SHELL: sign-in, navigation, and whichever page the hash names.
//
// Was a single screen. It is now the operator's tool for running the
// business, so the shell owns three things and nothing else: who you are,
// where you are, and keeping both when you reload.
//
// SIGN IN WITH GOOGLE IS FIRST because the admin accounts are Google-linked
// and have no password - the form below it exists for accounts that do.
// ============================================================
import React, { useCallback, useEffect, useState } from 'react';
import { admin, signIn, signInWithGoogle, signOut, hasSession, whoAmI } from './api.js';
import GoogleButton from './GoogleButton.jsx';
import { useRoute, go } from './router.js';
import Dashboard from './pages/Dashboard.jsx';
import Overview from './pages/Overview.jsx';
import Catalogue from './pages/Catalogue.jsx';
import Review from './pages/Review.jsx';
import Users from './pages/Users.jsx';
import Stores from './pages/Stores.jsx';
import Prices from './pages/Prices.jsx';
import LayoutEditor from './pages/Layout.jsx';
import Contributions from './pages/Contributions.jsx';

const NAV = [
  { path: 'dashboard', label: 'Dashboard' },
  { path: 'overview', label: 'Worklists' },
  { path: 'catalogue', label: 'Catalogue' },
  { path: 'stores', label: 'Stores' },
  { path: 'prices', label: 'Price quarantine' },
  { path: 'layout', label: 'Floor plans' },
  { path: 'contributions', label: 'Contributions' },
  { path: 'review', label: 'Label review' },
  { path: 'users', label: 'Accounts' },
];

export default function App() {
  const [me, setMe] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [booted, setBooted] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const route = useRoute();

  const load = useCallback(async () => {
    setErr(null);
    try {
      const m = await admin.me();
      setMe(m.admin || m);
    } catch (e) {
      if (e.status === 403) {
        // Name the account that was refused. Without it this message cannot
        // be acted on: a wrong-account problem and a missing-role problem
        // look identical and have completely different fixes. Avi lost two
        // rounds to exactly that - Chrome had picked his other Google
        // identity.
        let who = '';
        try {
          const m2 = await whoAmI();
          const u = m2.user || m2.data?.user || m2;
          if (u?.email) who = ` Signed in as ${u.email}.`;
        } catch { /* a nicety, not the error */ }
        setErr(`Not staff.${who} Ask an existing admin to grant the role.`);
        signOut(); setMe(null);
      } else if (e.status === 401) {
        signOut(); setMe(null);
      } else setErr(e.message);
    }
  }, []);

  useEffect(() => {
    if (!hasSession()) { setBooted(true); return; }
    load().finally(() => setBooted(true));
  }, [load]);

  const doGoogle = useCallback(async (idToken) => {
    setBusy(true); setErr(null);
    try { await signInWithGoogle(idToken); await load(); }
    catch (e) { setErr(e.status === 403 ? 'That Google account is not staff.' : e.message); }
    finally { setBusy(false); }
  }, [load]);

  const doSignIn = async (e) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try { await signIn(email.trim(), password); setPassword(''); await load(); }
    catch (e2) { setErr(e2.status === 401 ? 'Wrong email or password.' : e2.message); }
    finally { setBusy(false); }
  };

  if (!booted) return <div className="wrap"><div className="empty">Loading…</div></div>;

  if (!me) {
    return (
      <div className="wrap">
        <form className="login" onSubmit={doSignIn}>
          <h1>Smart Cart — Operations</h1>
          <p>Sign in with your Smart Cart account. Staff only — everyone else gets a 403
            whatever they do here.</p>
          {err && <div className="msg err">{err}</div>}
          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 16 }}>
            <GoogleButton onToken={doGoogle} onError={setErr} disabled={busy} />
          </div>
          <div className="or">or sign in with a password</div>
          <input type="email" placeholder="Email" autoComplete="username"
            value={email} onChange={(e) => setEmail(e.target.value)} required />
          <input type="password" placeholder="Password" autoComplete="current-password"
            value={password} onChange={(e) => setPassword(e.target.value)} required />
          <button className="btn primary" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>
    );
  }

  const Page = {
    dashboard: Dashboard,
    overview: Overview,
    catalogue: Catalogue,
    stores: Stores,
    prices: Prices,
    layout: LayoutEditor,
    contributions: Contributions,
    review: Review,
    users: Users,
  }[route.path] || Dashboard;

  return (
    <div className="shell">
      <nav className="side">
        <div className="brand">Smart Cart<span>Operations</span></div>
        {NAV.map((n) => (
          <button key={n.path}
            className={`nav${route.path === n.path ? ' on' : ''}`}
            onClick={() => go(n.path)}>
            {n.label}
          </button>
        ))}
        <div className="side-foot">
          <div className="mono-sm">{me.email}</div>
          <button className="btn" onClick={() => { signOut(); setMe(null); }}>Sign out</button>
        </div>
      </nav>
      <main className="main">
        {err && <div className="msg err">{err}</div>}
        <Page me={me} />
      </main>
    </div>
  );
}
