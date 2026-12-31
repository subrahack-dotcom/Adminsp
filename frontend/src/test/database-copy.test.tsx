import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn(), role: "admin", modal: null as ReactNode }));
vi.mock("@/components/admin/core", () => ({
  useAdmin: () => ({ call: mocks.call, toast: mocks.toast, role: mocks.role, connected: true, openModal: (node: ReactNode) => { mocks.modal = node; } }),
}));
vi.mock("@/components/admin/users", () => ({
  Confirm: ({ yes, text, onYes }: { yes: string; text: ReactNode; onYes: () => Promise<unknown> }) => <div><p data-testid="ask">{text}</p><button onClick={() => void onYes()}>{yes}</button></div>,
}));
import { DatabaseCopy } from "@/components/admin/database-copy";

afterEach(() => { cleanup(); vi.clearAllMocks(); mocks.role = "admin"; mocks.modal = null; });
const FROM = "postgresql://a:b@old.example/shop", TO = "postgresql://c:d@new.example/shop";
const job = { state: "running", step: "Copying rows", table: "users", tablesDone: 1, tablesTotal: 4, rowsDone: 10, rowsTotal: 40, from: "old.example/shop", to: "new.example/shop", startedAt: "2026-12-31T10:00:00Z", finishedAt: null, error: null };
const show = () => render(<QueryClientProvider client={new QueryClient()}><DatabaseCopy /></QueryClientProvider>);
function answers(check: object, status: object | null = null) {
  mocks.call.mockImplementation((method: string, path: string) => Promise.resolve(method === "GET" ? { job: status } : path === "/db-copy/check" ? check : { job }));
}
async function press() {
  fireEvent.change(screen.getByLabelText("Copy from"), { target: { value: FROM } });
  fireEvent.change(screen.getByLabelText("Copy to"), { target: { value: TO } });
  fireEvent.click(screen.getByRole("button", { name: "Copy all data" }));
  await waitFor(() => expect(mocks.modal).not.toBeNull());
  return render(<>{mocks.modal}</>);
}

describe("Settings: database copy", () => {
  it("nothing is copied on the first press: the owner is asked first, then the copy starts and shows its progress", async () => {
    answers({ sourceTables: 4, sourceBytes: 52428800, targetTables: 0, from: "old.example/shop", to: "new.example/shop" });
    show();
    await press();
    expect(mocks.call).toHaveBeenCalledWith("POST", "/db-copy/check", { body: { from: FROM, to: TO } });
    expect(mocks.call.mock.calls.some((c) => c[1] === "/db-copy/start")).toBe(false);
    expect(screen.getByTestId("ask").textContent).toContain("4 tables (50.0 MB)");
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", "/db-copy/start", { body: { from: FROM, to: TO, replace: false } }));
    await waitFor(() => expect(screen.getByTestId("database-copy-status").textContent).toContain("1/4 tables · 10/40 rows"));
  });
  it("a target that already has tables is erased only after the owner agrees to exactly that", async () => {
    answers({ sourceTables: 4, sourceBytes: 2048, targetTables: 3, from: "old.example/shop", to: "new.example/shop" });
    show();
    await press();
    expect(screen.getByTestId("ask").textContent).toContain("already has 3 tables. Everything in it is erased first.");
    fireEvent.click(screen.getByRole("button", { name: "Erase and copy" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", "/db-copy/start", { body: { from: FROM, to: TO, replace: true } }));
  });
  it("both strings are needed, and only the main admin sees the card", () => {
    answers({});
    show();
    fireEvent.click(screen.getByRole("button", { name: "Copy all data" }));
    expect(mocks.toast).toHaveBeenCalledWith("Paste both connection strings", "bad");
    expect(mocks.call.mock.calls.some((c) => c[0] === "POST")).toBe(false);
    cleanup(); mocks.role = "manager";
    expect(show().container.innerHTML).toBe("");
  });
  it("saved strings are used without typing, show only the address, and one can be changed by itself", async () => {
    const saved = { from: "old.example/shop", to: "new.example/shop" };
    mocks.call.mockImplementation((method: string, path: string) => Promise.resolve(
      method === "GET" ? { job: null, saved } : method === "PUT" ? { saved: { ...saved, to: "third.example/shop" } } : path === "/db-copy/check" ? { sourceTables: 4, sourceBytes: 2048, targetTables: 0, from: saved.from, to: "third.example/shop" } : { job }));
    show();
    expect((await screen.findByTestId("saved-to")).textContent).toContain("new.example/shop");
    fireEvent.click(screen.getByRole("button", { name: "Change Copy to" }));
    fireEvent.change(screen.getByLabelText("Copy to"), { target: { value: TO } });
    fireEvent.click(screen.getByRole("button", { name: /Save string/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("PUT", "/db-copy/strings", { body: { to: TO } }));
    await waitFor(() => expect(screen.getByTestId("saved-to").textContent).toContain("third.example/shop"));
    fireEvent.click(screen.getByRole("button", { name: "Copy all data" }));
    await waitFor(() => expect(mocks.modal).not.toBeNull());
    render(<>{mocks.modal}</>);
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", "/db-copy/start", { body: { replace: false, expect: { from: "old.example/shop", to: "third.example/shop" } } }));
  });
});
