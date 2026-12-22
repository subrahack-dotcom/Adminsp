# Roadmap
- Decided (owner, 2026-12-22): data, accounts and bots stay on the existing Railway server; Lovable Cloud is not used. `BACKEND_URL` is set to the address the owner confirmed.
- [ ] Owner signs in, so the signed-in admin and seller screens can be checked against the live server.
- [ ] The live server reports version 2026-12-18.price-changes-1; `server/` here is 2026-12-22.admin-presets-1 (adds Admin → Presets and official bot presets, migration 064). Newer server changes go live only when the owner redeploys `server/` on Railway.
- [ ] The live server must allow this website's address (its `ALLOWED_ORIGINS` setting) only if the browser ever calls it directly; today all calls go through the website's own server functions.
- Server tests: 309 pass on a throwaway Postgres (2026-12-22). Until the Railway redeploy, the Presets page only says a redeploy is needed and bots show no official presets.
- Not decided: a User/Reseller/Pro preset sets prices once; a later supplier Load or an active master preset can change them again.
- [ ] Publish and point the domain here when the owner is ready.
- Older task list carried in the archive (unverified): docs/handoff/source-roadmap.md
