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

Sign in with your normal Smart Cart account. `users.role` must be `'admin'`;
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

## Deploying to Vercel

The portal lives in this repository under `admin/`, so Vercel needs its root
directory set. Render builds only the repository root and ignores this folder.

1. Vercel → **Add New Project** → import this repository.
2. **Root Directory**: `admin`
3. Framework preset: **Vite** (detected). Build `npm run build`, output `dist`.
4. Environment variable: `VITE_API_URL = https://smart-cart-api.onrender.com`
5. Deploy.

`vercel.json` sets SPA rewrites and `X-Robots-Tag: noindex` — this should
never be indexed.

### One thing to decide after the first deploy

The API currently sends `Access-Control-Allow-Origin: *` because
`FRONTEND_URL` is unset on Render. That is not a hole on its own — every route
needs a bearer token, and CORS does not protect a token-authenticated API —
but once the portal has a stable URL, setting `FRONTEND_URL` narrows it. Note
that it would then also have to allow the mobile app's origin.
