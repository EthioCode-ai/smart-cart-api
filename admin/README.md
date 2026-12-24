# Smart Cart — Admin portal

Staff-only review tool. React + Vite, deployed to Vercel, talking to the
Render API. Nothing here is shared with the mobile app's build or fingerprint.

## What it does today

**Label review.** 13 additive findings across 5 products are awaiting a
decision, and the dictionary behind them requires a person to check each
against the actual package:

> All hits are provisional. Verify OCR against the package including nested
> ingredients, negations, alternative oils, ambiguous acronyms, lake colors
> and separate declarations.

So the screen is built around the **panel**, not the findings. The exact
ingredient text a match came from is shown with the matched wording marked in
place — confirming a match without seeing what it matched in is agreeing with
us, not reviewing anything. Checked against the real data first: all 13
actionable findings are highlightable verbatim in their own panel, and no
product in the queue is missing its text.

Grouped by package, because a reviewer holds one product and settles
everything on it at once.

### Deliberate choices

- **Neutral findings are shown but not selectable.** 44 of the 57 pending
  findings are `inventory` — citric acid, guar gum, lecithin — which never
  reach a shopper, so there is no decision to make. Products carrying *only*
  neutral findings are kept out of the queue entirely (`?includeNeutral=1` to
  see them): 15 of 20 cards would otherwise have both buttons greyed out, and
  a reviewer who learns to scroll past most of the queue will scroll past a
  real one.
- **"Labels NOT read" sits beside the findings, equally prominent.** 1,326
  products have never had a panel read. An empty queue is not a clean
  catalogue and the screen says so.
- **A rejection updates, never deletes.** The finding keeps its decision and
  the reviewer's name, so "why did the app stop mentioning Red 40 in this"
  has an answer.
- **No scores.** Nothing is counted, graded or totalled anywhere.

## What it does not do yet

**Layout corrections.** That queue is empty by construction: `POST /path`,
`confirm` and `report` all write `status: 'approved'` directly, so all 88
contributions on record are already settled. Building that reviewer means
building the pending/approval path first, plus enforcing the no-delete rule
server-side — today it holds only because the mapping screen's Remove button
edits your own local draft.

## Auth

**Sign in with Google.** The admin account is Google-linked and has **no
password**, so the password form could never work for it — Google is the
primary route and the password form below it is only for accounts that do
have one.

The button sends **only the ID token**. The server verifies it against Google,
requires the audience to be one of our own OAuth clients, and takes the email
and subject from the verified claims — nothing the caller sends is read. (That
endpoint previously treated the token as optional and read the identity out of
the request body; see `src/routes/auth.google.test.js`.)

### Setting up the OAuth client — one-time

1. Google Cloud Console → **APIs & Services → Credentials**
2. **Create credentials → OAuth client ID → Web application**
3. **Authorised JavaScript origins**: `https://smart-cart-admin-pi.vercel.app`
   (add `http://localhost:5173` too if you want `npm run dev` to work)
4. Copy the client ID, then:
   - Vercel → this project → Environment Variables →
     `VITE_GOOGLE_CLIENT_ID` = the new client ID
   - Render → the API → `GOOGLE_CLIENT_IDS` = the three existing client IDs
     plus this new one, comma-separated. The backend defaults to the three
     mobile ones, so this variable only needs setting once the web client
     exists.
5. Redeploy both.

Until step 4 is done the portal says so rather than showing a button that
cannot work.

## Account roles

`users.role` must be `'admin'`;
everyone else gets 403 on every route, verified in production against all four
endpoints. Grant with an explicit UPDATE — never from anything a client sends:

```sql
UPDATE users SET role = 'admin' WHERE email = '<address>';
```

The role is read from the **database on every request**, not from the token,
so revoking admin takes effect on the next call rather than whenever a token
expires. A failed role lookup returns 503, never access.

Tokens: the access token is held in memory, the refresh token in
`sessionStorage` — so a reload survives and closing the tab signs you out.
Not `localStorage`: the refresh token is good for a year and this portal can
promote prices into the moat.

## Running it

```bash
cd admin
npm install
cp .env.example .env     # VITE_API_URL
npm run dev
```

## Deploying

**Live:** https://smart-cart-admin-pi.vercel.app

Connected to this repository, so a push to `main` that touches `admin/`
deploys automatically.

| Setting | Value | Why it matters |
|---|---|---|
| Root Directory | `admin` | Without it a git build tries to build the Node API as a Vite app |
| Framework | `vite` | |
| Skip unaffected | on | A backend-only commit does not rebuild the portal |
| `VITE_API_URL` | production + development | Preview falls back to the same URL in `api.js` |

Deploying by hand, when needed:

```bash
cd admin
npx vercel deploy --prod --yes --scope ethiocode-ais-projects
```

### Who can reach it

Two gates. **Vercel Authentication** is on for every `.vercel.app` URL
(`ssoProtection: all_except_custom_domains`), so the page 302s to Vercel SSO
before it even renders — you must be signed into the Vercel team. Then the
portal's own sign-in needs a Smart Cart account with `role = 'admin'`.

`vercel.json` adds `X-Robots-Tag: noindex`, `X-Frame-Options: DENY` and
`Referrer-Policy: no-referrer`, all verified on the live response.

### A note on the connector

The Vercel MCP connector is **read-only**: listing teams, projects and
namespaces works, but `create_git_project` and project updates both return
403. Everything that writes goes through the CLI (`npx vercel login --github`
prints a device code to approve in a browser; `vercel whoami` hangs silently
when there is no token).

### One thing to decide later

The API currently sends `Access-Control-Allow-Origin: *` because
`FRONTEND_URL` is unset on Render. That is not a hole on its own — every route
needs a bearer token, and CORS does not protect a token-authenticated API —
but it could be narrowed now that the portal has a stable URL. It would then
also have to allow the mobile app's origin.
