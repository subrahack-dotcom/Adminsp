import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

type Sent = { data: { path: string; query?: Record<string, string> } };
const mocks = vi.hoisted(() => ({ api: vi.fn<(sent: Sent) => Promise<{ ok: true; json: string }>>() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/lib/admin-auth.functions", () => ({ adminApi: mocks.api, portalApi: mocks.api }));
import { AdminProvider } from "@/components/admin/core";
import { LogsPage } from "@/components/admin/more";

afterEach(cleanup);
const ROLE = "admin";
let answer: (actor: string) => void;
const log = (actor: string) => JSON.stringify({ data: [{ id: actor, actor, action: "sign_in", target_type: null, target_id: null, details: null, ip: null, created_at: "2026-12-25T00:00:00Z" }], actions: ["sign_in"], total: 1, page: 1, limit: 30 });

it("asks once for a typed word and keeps the list until the answer, but never under another filter", async () => {
  mocks.api.mockResolvedValueOnce({ ok: true, json: log("first") });
  render(<QueryClientProvider client={new QueryClient()}><AdminProvider connected role={ROLE} go={vi.fn()}><LogsPage /></AdminProvider></QueryClientProvider>);
  await screen.findByText("first");
  mocks.api.mockImplementation(() => new Promise((done) => { answer = (actor) => done({ ok: true, json: log(actor) }); }));
  const box = screen.getByPlaceholderText("Search logs…");
  for (const value of ["s", "se", "second"]) fireEvent.change(box, { target: { value } });
  await vi.waitFor(() => expect(mocks.api).toHaveBeenCalledTimes(2));
  expect(mocks.api.mock.calls[1]?.[0].data.query?.["q"]).toBe("second");
  expect(screen.getByText("first")).toBeTruthy();
  answer("second");
  await screen.findByText("second");
  expect(screen.queryByText("first")).toBeNull();
  fireEvent.change(screen.getByLabelText("Action"), { target: { value: "sign_in" } });
  await vi.waitFor(() => expect(mocks.api).toHaveBeenCalledTimes(3));
  expect(screen.queryByText("second")).toBeNull();
});
