import { describe, expect, it } from "vitest";
import { alertsProblem, lastSaleLine, tidyIds, type AlertsForm } from "@/lib/admin-alerts";
import { botTabs } from "@/components/hosting/bot-panel";

const TOKEN = "987654321:BBHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw";
const base: AlertsForm = { on: true, token: TOKEN, send_admin: true, extra_ids: [], events: {} };

describe("admin alerts form", () => {
  it("can be saved switched off with nothing filled in", () => {
    expect(alertsProblem({ ...base, on: false, token: "" }, false)).toBeNull();
  });
  it("needs the second bot's token before it is switched on, unless one is already saved", () => {
    expect(alertsProblem({ ...base, token: "" }, false)).toBe("Paste the alert bot token first");
    expect(alertsProblem({ ...base, token: "" }, true)).toBeNull();
    expect(alertsProblem({ ...base, token: "not a token" }, true)).toMatch(/BotFather/);
  });
  it("goes only to the bot admin and the IDs the owner added: at least one receiver, at most five extra, numbers only", () => {
    expect(alertsProblem({ ...base, send_admin: false }, true)).toMatch(/Choose who gets the alerts/);
    expect(alertsProblem({ ...base, send_admin: false, extra_ids: ["5400113187"] }, true)).toBeNull();
    expect(alertsProblem({ ...base, extra_ids: ["@someone"] }, true)).toMatch(/not a Telegram ID/);
    expect(alertsProblem({ ...base, extra_ids: ["71000001", "71000002", "71000003", "71000004", "71000005", "71000006"] }, true)).toBe("At most 5 extra Telegram IDs");
    expect(tidyIds([" 5400113187 ", "", "5400113187", "8615384039"])).toEqual(["5400113187", "8615384039"]);
  });
  it("shows the Alerts tab only on a bot the admin opened alerts for", () => {
    const ids = (notify: boolean, alerts: boolean) => botTabs(notify, alerts).map(([id]) => id);
    expect(ids(false, false)).not.toContain("alr");
    expect(ids(true, false)).not.toContain("alr");
    expect(ids(false, true)).toContain("alr");
    expect(ids(false, true)).not.toContain("ntf");
  });
});

describe("lastSaleLine", () => {
  const sale = { item: "Demon — 1 day", at: "2026-12-16T03:00:00.000Z", sent: false, old_server: false, note: "" };
  it("says nothing when the sale was announced or there is no sale", () => {
    expect(lastSaleLine({ ...sale, sent: true, old_server: true }, "purchase message")).toBeNull();
    expect(lastSaleLine(null, "alert")).toBeNull();
  });
  it("names an old copy of the server before any other reason", () => {
    expect(lastSaleLine({ ...sale, old_server: true, note: "switched off" }, "purchase message")).toMatch(/Demon — 1 day.*old copy of the shop server.*must be stopped/);
  });
  it("gives the server's reason, and a general one for an alert", () => {
    expect(lastSaleLine({ ...sale, note: "Both were switched off." }, "purchase message")).toMatch(/made no purchase message: Both were switched off\.$/);
    expect(lastSaleLine(sale, "purchase message")).toBeNull();
    expect(lastSaleLine(sale, "alert")).toMatch(/purchase alerts were switched off/);
  });
});
