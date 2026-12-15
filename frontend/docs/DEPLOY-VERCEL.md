# Deploying the website (frontend) on Vercel

The repository has two folders: `frontend/` (this website, for Vercel) and `server/` (the API server, stays on Railway; in Railway set the service's Root Directory to `server`). Only the website goes to Vercel.

1. Push this repository to GitHub and import it in Vercel (Settings -> Root Directory = `frontend`).
2. Vercel reads `vercel.json`: install = `bun install --frozen-lockfile`, build = `NITRO_PRESET=vercel bun run build`. Leave "Framework Preset" on Other. Do not set an output directory (the build writes `.vercel/output`).
3. Environment variables (Production, and Preview if used):
   - `BACKEND_URL` = the Railway server's https address, no trailing slash.
   - `SESSION_SECRET` = a new random secret of 32+ characters (`openssl rand -base64 48`). Changing it signs everyone out.
4. Settings -> Functions -> Region: pick the region nearest to the Railway service's region. Every page action is one call Vercel -> Railway, so this is the biggest speed factor.
5. Railway variables to check before launch: `PUBLIC_URL` = the Railway server's own https address (needed for Telegram bot webhooks), `NODE_ENV=production`, and redeploy so the newest `server/` code and migrations are live.
6. After the first deploy: open the Vercel address, sign in as admin and as a seller, buy one cheap key, make one small deposit.

Notes
- The browser never talks to Railway directly; server functions on Vercel do. No CORS change is needed on Railway for the website.
- `.vercelignore` keeps `docs/` and the notes out of the Vercel build. `.site-import/` must stay: the dashboards import its CSS.
- Fonts and the welcome sound are served from `public/media/`.
