# Admin Shops website (frontend)

This folder is the website (deploy on Vercel with Root Directory = `frontend`). The API server is in `../server/` (deploy on Railway with Root Directory = `server`).

Deploy steps: `docs/DEPLOY-VERCEL.md`. Run locally: `bun install`, then `BACKEND_URL=<server address> SESSION_SECRET=<32+ random characters> bun run dev`. Tests: `bun run test`.
