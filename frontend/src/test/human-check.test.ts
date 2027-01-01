import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHECK_REFRESH, CHECK_RELOAD_GAP_MS, CHECK_RELOADING, checkedFetch, humanCheck, isHumanCheck, passHumanCheck } from "@/lib/human-check";

const page = "<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>";
const challenge = () => new Response(page, { status: 403, headers: { "content-type": "text/html; charset=UTF-8", "cf-mitigated": "challenge" } });

describe("Cloudflare human check on an open page", () => {
  const reload = vi.fn();
  beforeEach(() => { reload.mockReset(); humanCheck.reload = reload; sessionStorage.clear(); document.body.innerHTML = ""; });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("knows the check page by its header or by its body, and leaves real answers alone", async () => {
    expect(await isHumanCheck(challenge())).toBe(true);
    expect(await isHumanCheck(new Response(page, { status: 403, headers: { "content-type": "text/html" } }))).toBe(true);
    expect(await isHumanCheck(Response.json({ error: "Forbidden" }, { status: 403 }))).toBe(false);
    expect(await isHumanCheck(new Response("<html>Server error</html>", { status: 500, headers: { "content-type": "text/html" } }))).toBe(false);
    expect(await isHumanCheck(Response.json({ ok: true }))).toBe(false);
  });

  it("reloads the page and shows a short message instead of the check page's HTML", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => challenge()));
    await expect(checkedFetch("/_serverFn/x")).rejects.toThrow(CHECK_RELOADING);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("passes a normal answer through untouched", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true })));
    expect(await (await checkedFetch("/api/live")).json()).toEqual({ ok: true });
    expect(reload).not.toHaveBeenCalled();
  });

  it("does not reload again within the gap, so a check that keeps failing never loops the page", () => {
    expect(passHumanCheck(1_000_000)).toBe(true);
    expect(passHumanCheck(1_000_000 + CHECK_RELOAD_GAP_MS - 1)).toBe(false);
    expect(passHumanCheck(1_000_000 + CHECK_RELOAD_GAP_MS)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("never reloads over text being typed; it asks for a refresh instead", async () => {
    const field = document.createElement("textarea");
    document.body.append(field); field.value = "half a message"; field.focus();
    vi.stubGlobal("fetch", vi.fn(async () => challenge()));
    await expect(checkedFetch("/_serverFn/x")).rejects.toThrow(CHECK_REFRESH);
    expect(reload).not.toHaveBeenCalled();
  });
});
