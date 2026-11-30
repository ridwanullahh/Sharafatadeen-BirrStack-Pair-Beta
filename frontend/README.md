# Sharafatadeen CF Pages Frontend (static pair)

> BismiLLAH. Static zero-worker frontend for Cloudflare Pages consuming THIS repo's BirrStack pair backend live.

## Deploy
```bash
cd frontend
npm install
API_BASE=https://sharafatadeen-birrstack-pair.onrender.com \
SITE_BASE=https://sharafatadeen.pages.dev \
npm run build     # writes public/app-config.js from the env, then astro build
npx wrangler pages deploy ./dist --project-name=sharafatadeen --commit-dirty=true
```
Env contract (CF Pages → Settings → Environment variables, plain text, editable anytime): `API_BASE` (the pair backend URL), `SITE_BASE`, `PUBLIC_SITE_URL`. NO secrets ever here (§5.5A).

## Doctrine
- Zero CF workers/functions (_redirects is the static asset layer, not compute)
- No data baking: pages ship shells; ALL dynamic data fetched live at runtime from API_BASE
- Auth: JWT in JSON body persisted client-side (cross-origin Set-Cookie cannot land on pages.dev)
