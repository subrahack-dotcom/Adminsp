import asyncio, os, re, json
from pathlib import Path
from playwright.async_api import async_playwright, expect
D = Path(__file__).parent; S = D / "screenshots"; S.mkdir(parents=True, exist_ok=True)
expect.set_options(timeout=20_000)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(headless=True)
        c = await b.new_context(viewport={"width": 424, "height": 1800}, device_scale_factor=2)
        page = await c.new_page()
        page.on("dialog", lambda d: (print("DIALOG:", d.type, d.message[:200]), asyncio.ensure_future(d.dismiss())))
        async def dump(name):
            html = await page.evaluate("document.body.outerHTML")
            (D / f"{name}.html").write_text(html)
            await page.screenshot(path=S / f"{name}.png")
            print("saved", name, len(html))
        try:
            await page.goto(os.environ["REAL_SHOP_URL"], wait_until="domcontentloaded")
            pw = page.locator("input[type=password]").filter(visible=True)
            await expect(pw).to_be_visible()
            user = page.locator("input:not([type=password]):not([type=hidden]):not([type=checkbox])").filter(visible=True).first
            await user.fill(os.environ["REAL_SHOP_USERNAME"]); await pw.fill(os.environ["REAL_SHOP_PASSWORD"]); await pw.press("Enter")
            await expect(page.get_by_role("button", name="GENERATE KEYS")).to_be_visible(timeout=30000)
            # assets
            css = await page.evaluate("""async()=>{let out='';for(const s of document.styleSheets){try{out+='/* '+(s.href||'inline')+' */\\n'+[...s.cssRules].map(r=>r.cssText).join('\\n')+'\\n'}catch(e){out+='/* blocked '+s.href+' */\\n'}}return out}""")
            (D/"site.css").write_text(css)
            srcs = await page.evaluate("[...document.scripts].map(s=>s.src||('inline:'+s.textContent.length))")
            print("scripts:", [re.sub(r'https?://[^/]+','',s) for s in srcs])
            n=0
            for s in srcs:
                if s.startswith("inline:"):
                    continue
                t = await page.evaluate("u=>fetch(u).then(r=>r.text())", s)
                (D/f"script{n}.js").write_text(t); n+=1
            inl = await page.evaluate("[...document.scripts].filter(s=>!s.src).map(s=>s.textContent)")
            for i,t in enumerate(inl): (D/f"inline{i}.js").write_text(t)
            main_ = page.get_by_role("main")
            products = main_.get_by_role("button", name="Products", exact=True)
            manage = main_.get_by_role("button", name="MANAGE MY SHOP")
            logs = main_.get_by_role("button", name="Logs")
            for attempt in range(6):
                if await logs.is_visible(): break
                await page.get_by_role("button", name="menu").click()
                await page.get_by_role("button", name="Bot Hosting").click()
                try: await expect(logs).to_be_visible(timeout=10000)
                except AssertionError: pass
            await expect(logs).to_be_visible()
            await dump("hosting")
            await logs.click(); await asyncio.sleep(2); await dump("logs")
            await page.get_by_role("button", name="CLOSE").click()
            async def open_manage():
                for attempt in range(6):
                    if await products.is_visible(): return
                    if await manage.is_visible(): await manage.click()
                    else:
                        await page.get_by_role("button", name="menu").click()
                        await page.get_by_role("button", name="Bot Hosting").click()
                    try: await expect(products.or_(manage)).to_be_visible(timeout=10000)
                    except AssertionError: pass
                await expect(products).to_be_visible()
            for tab in ["Sales","Products","Categories","Users","Payment","Broadcast","Control"]:
                await open_manage()
                await main_.locator("button.chip").filter(has_text=tab).click()
                await asyncio.sleep(4)
                await open_manage()
                if tab=="Products":
                    d = main_.locator("details").first
                    if await d.count(): await d.locator("summary").click(); await asyncio.sleep(1)
                await dump("tab-"+tab.lower())
        except Exception:
            print("URL path:", re.sub(r"https?://[^/]+", "", page.url))
            print((await page.locator("body").aria_snapshot())[:2000])
            raise
        finally:
            await b.close()
asyncio.run(main())
