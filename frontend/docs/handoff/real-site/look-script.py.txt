import asyncio, os, re
from pathlib import Path
from playwright.async_api import async_playwright, expect
S = Path(__file__).parent / "screenshots"; S.mkdir(parents=True, exist_ok=True)
expect.set_options(timeout=20_000)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(headless=True)
        c = await b.new_context(viewport={"width": 430, "height": 1800})
        page = await c.new_page()
        try:
            await page.goto(os.environ["REAL_SHOP_URL"], wait_until="domcontentloaded")
            pw = page.locator("input[type=password]").filter(visible=True)
            await expect(pw).to_be_visible()
            await page.screenshot(path=S / "0-login.png")
            user = page.locator("input:not([type=password]):not([type=hidden]):not([type=checkbox])").filter(visible=True).first
            await user.fill(os.environ["REAL_SHOP_USERNAME"])
            await pw.fill(os.environ["REAL_SHOP_PASSWORD"])
            await pw.press("Enter")
            await expect(pw).to_be_hidden()
            print("signed in; url path:", re.sub(r"https?://[^/]+", "", page.url))
            nav = page.get_by_role("button", name="Bot Hosting")
            await expect(page.get_by_role("button", name="GENERATE KEYS")).to_be_visible(timeout=30000)
            main = page.get_by_role("main")
            page.on("dialog", lambda d: (print("DIALOG:", d.type, d.message[:300]), asyncio.ensure_future(d.dismiss())))
            products = main.get_by_role("button", name="Products", exact=True)
            manage = main.get_by_role("button", name="MANAGE MY SHOP")
            async def open_manage():
                for attempt in range(6):
                    if await products.is_visible(): return
                    if await manage.is_visible():
                        await manage.click()
                    else:
                        await page.get_by_role("button", name="menu").click()
                        await page.get_by_role("button", name="Bot Hosting").click()
                    try:
                        await expect(products.or_(manage)).to_be_visible(timeout=10000)
                    except AssertionError:
                        pass
                await expect(products).to_be_visible()
            await open_manage()
            grp = main.get_by_role("group").filter(has_text="ZREX NONROOT")
            for attempt in range(5):
                await open_manage()
                await main.locator("button.chip").filter(has_text="Products").click()
                try:
                    await expect(grp).to_be_visible(timeout=12000)
                    await asyncio.sleep(2)
                    if await grp.is_visible(): break
                except AssertionError:
                    pass
            await expect(grp).to_be_visible()
            await grp.locator("summary").click()
            await asyncio.sleep(1)
            await grp.screenshot(path=S / "5-product-open.png")
            print("=== PRODUCT GROUP ===")
            print((await grp.aria_snapshot())[:2500])
            await main.get_by_role("button", name="‹ Bot Hosting").click()
            logs = main.get_by_role("button", name="Logs")
            await expect(logs).to_be_visible(timeout=20000)
            await page.screenshot(path=S / "2-hosting.png")
            await logs.click()
            await asyncio.sleep(2)
            await page.screenshot(path=S / "6-logs.png")
            snap = await page.locator("body").aria_snapshot()
            i = snap.find("dialog")
            print("=== LOGS ===")
            print(snap[i-50:i+900] if i >= 0 else re.sub(r'\n\s+- option "[^\n]*', '', (await main.aria_snapshot()))[:1500])
        except Exception:
            print("URL path:", re.sub(r"https?://[^/]+", "", page.url))
            print((await page.locator("body").aria_snapshot())[:3000])
            await page.screenshot(path=S / "failure.png")
            raise
        finally:
            await b.close()
asyncio.run(main())
