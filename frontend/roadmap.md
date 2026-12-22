# Roadmap
- Decided (owner, 2026-12-22, confirming the archive's note): data, accounts and bots stay on the existing Railway server; Lovable Cloud is not used.
- [ ] Owner confirms BACKEND_URL (set from the archive notes) and signs in, so signed-in admin and seller screens can be checked against the live server.
- [ ] Server changes in `server/` newer than the live version (live answered 2026-12-18.price-changes-1 on 2026-12-22) go live only when the owner redeploys `server/` on Railway; details in docs/handoff/source-roadmap.md and the archive's earlier notes.
- Server tests were not run in this project (the earlier project's note: 297 pass on a throwaway Postgres, `nix shell nixpkgs#postgresql_16`).
- [ ] Server version 2026-12-22.pay-link-switch-1 (also: the Pay by link button under a payment QR shows only while the bot owner's "Pay by link button" switch in Manage My Shop → Payment is on; off by default, setting `pay_link`; the website shows the switch only when the server sends it) includes the entry below; same wait on the Railway redeploy.
- [ ] Server version 2026-12-22.small-upi-pay-link-qr-1 (a plan under ₹1 is paid by UPI with ₹1, the extra stays in the wallet; the `/pay/<id>` page also shows the QR with Save QR, because UPI apps refuse link payments to a personal UPI ID) is committed, not live: waits on the owner redeploying `server/` on Railway. Owner confirmed the ₹1 rule (2026-12-22). Unchecked on real Telegram and a real UPI app.
- [ ] Publish and point the domain here when the owner is ready.
- Older task list from the source project: docs/handoff/source-roadmap.md
