// admin/src/GoogleButton.jsx
// ─────────────────────────────────────────────────────────────
// Google Identity Services, loaded on demand.
//
// WHY THIS EXISTS AT ALL
// The admin account signs in with Google and has no password, so the portal's
// password form could never have worked for it. That is the whole reason this
// file is here.
//
// The button hands back a signed ID token and nothing else. The server
// verifies it against Google, checks the audience is one of our own OAuth
// clients, and takes the email and subject from the VERIFIED CLAIMS - so
// there is deliberately nothing else for this component to send.
//
// If VITE_GOOGLE_CLIENT_ID is unset the component says so rather than
// rendering a button that cannot work.
// ─────────────────────────────────────────────────────────────
import React, { useEffect, useRef, useState } from 'react';

const CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID || '';
const SRC = 'https://accounts.google.com/gsi/client';

function loadScript() {
  if (window.google?.accounts?.id) return Promise.resolve();
  const existing = document.querySelector(`script[src="${SRC}"]`);
  if (existing) {
    return new Promise((res, rej) => {
      existing.addEventListener('load', res);
      existing.addEventListener('error', () => rej(new Error('Could not load Google sign-in')));
    });
  }
  return new Promise((res, rej) => {
    const el = document.createElement('script');
    el.src = SRC;
    el.async = true;
    el.defer = true;
    el.onload = res;
    el.onerror = () => rej(new Error('Could not load Google sign-in'));
    document.head.appendChild(el);
  });
}

export default function GoogleButton({ onToken, onError, disabled }) {
  const box = useRef(null);
  const [state, setState] = useState(CLIENT_ID ? 'loading' : 'unconfigured');

  useEffect(() => {
    if (!CLIENT_ID) return undefined;
    let cancelled = false;

    loadScript()
      .then(() => {
        if (cancelled || !box.current) return;
        window.google.accounts.id.initialize({
          client_id: CLIENT_ID,
          callback: (response) => {
            if (response?.credential) onToken(response.credential);
            else onError?.('Google returned no credential');
          },
          // Staff tool: never silently resume a session the person did not
          // ask for on this visit.
          auto_select: false,
          cancel_on_tap_outside: true,
        });
        window.google.accounts.id.renderButton(box.current, {
          theme: 'filled_black',
          size: 'large',
          width: 300,
          text: 'signin_with',
          shape: 'rectangular',
        });
        setState('ready');
      })
      .catch((e) => { if (!cancelled) { setState('failed'); onError?.(e.message); } });

    return () => { cancelled = true; };
  }, [onToken, onError]);

  if (state === 'unconfigured') {
    return (
      <div className="msg err" style={{ marginBottom: 0 }}>
        Google sign-in is not configured. Set <code>VITE_GOOGLE_CLIENT_ID</code> to a Web
        OAuth client whose authorised origin is this site, then redeploy.
      </div>
    );
  }
  if (state === 'failed') {
    return (
      <div className="msg err" style={{ marginBottom: 0 }}>
        Could not load Google sign-in. Check the network, then reload.
      </div>
    );
  }
  return (
    <div
      ref={box}
      style={{ opacity: disabled ? 0.5 : 1, pointerEvents: disabled ? 'none' : 'auto' }}
    />
  );
}
