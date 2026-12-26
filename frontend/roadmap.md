# Roadmap
Imported from admin-shops-updated_1.zip on 2026-12-25 (website at the root, `server/` beside it). Earlier notes: `docs/handoff/`. Migration record: `.lovable/migrate-external-project/ledger.json`.
Decided (owner, 2026-12-25): data, accounts and bots stay on Railway. Website uses the address in the BACKEND_URL setting (the only address answering on 2026-12-25; an older address answers "Application not found").
- [ ] Owner signs in here with a real account, to confirm the signed-in screens against the live server. Not tried: needs their password.
- [ ] Owner redeploys `server/` on Railway: the live server reports 2026-12-18.price-changes-1, the code here is 2026-12-25.emoji-remove-1.
- [ ] Owner tries one real payment and one bot message. Not tried here: live money and customers.
- [ ] Owner publishes and points the domain here.
- [ ] Owner redeploys `server/` on Railway (now version `2026-12-26.supplier-reply-1`, migrations 071 to 075; until then a pending order still shows the general "timeout or unclear answer" line instead of the supplier's real answer, the bot Sales screen shows no Profit, the admin home no Total profit, and the seller's home profit counts sub-seller bonus only, not their bots): until then the live server sends no margins (the bot Products screen works the margin out from the price and saves cost + margin as a plain price, which does not follow the cost) new shop products are not added hidden with a New tag, Load refuses the "replace my margins" tick box, and a deleted product still loses its margins. Checked by tests only, not against a real bot.
- [ ] Not done, owner has not asked yet: a shop product that is deleted or hidden in the main shop should show Maintenance in the bot instead of disappearing.
