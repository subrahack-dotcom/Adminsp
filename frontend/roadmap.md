# Roadmap
- Decided: data, accounts and bots stay on the owner's existing server (https://adminshop.up.railway.app, already on server version 2026-12-21.auto-load-6); Lovable Cloud is not used.
- [ ] Signed-in admin and seller screens on the live server are unchecked (waits on the owner signing in).
- [ ] Server version 2026-12-21.shop-news-push-1 (payment amount checks, bot price floor, Your stock on every bot plan, price/new-product notifications for every user, browser push) is committed but not live: waits on the owner redeploying `server/` on Railway, then one small real PanelPay payment to confirm the gateway's reply names the amount, and allowing notifications once on a real phone to confirm a push arrives.
- [ ] Browser push does not work on iPhone: it needs the site to be installable (Add to Home Screen), which was not asked for.
- [ ] Publish and point the domain here when the owner is ready (the website was on Vercel before).
- Older task list from the source project: docs/handoff/source-roadmap.md
