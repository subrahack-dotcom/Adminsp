# Admin Shops website (frontend)

Layout: the repository root holds only `frontend/` (this folder: the website, deployed on Vercel with Root Directory = `frontend`) and `server/` (the API server, deployed on Railway with Root Directory = `server`). Notes written before the split name paths from the old root: `src/`, `public/`, `docs/`, `HANDOFF.md`, `roadmap.md` are now inside `frontend/`; `server/` is its sibling (`../server/` from here).

Deploy steps: `docs/DEPLOY-VERCEL.md`. Run locally: `bun install`, then `BACKEND_URL=<server address> SESSION_SECRET=<32+ random characters> bun run dev`. Tests: `bun run test`.
