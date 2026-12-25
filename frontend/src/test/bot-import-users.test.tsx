import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn() }));
vi.mock("@/components/admin/core", () => ({
  useAdmin: () => ({ call: mocks.call, toast: mocks.toast }),
  useAction: () => ({ busy: false, run: (job: () => Promise<unknown>) => job() }),
  Modal: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
import { ImportUsersModal } from "@/components/admin/bot-import-users";

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const type = (value: string) => fireEvent.change(screen.getByLabelText("Old bot database address"), { target: { value } });

describe("Bring users from old bot", () => {
  it("refuses anything that is not a PostgreSQL address and sends nothing", () => {
    render(<ImportUsersModal bot={{ id: "b1", name: "Old shop" }} />);
    type("https://example.com");
    fireEvent.click(screen.getByRole("button", { name: "Bring users" }));
    expect(mocks.call).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining("postgres://"), "bad");
  });
  it("sends the address to that bot and shows how many users and how much balance came in", async () => {
    mocks.call.mockResolvedValue({ found: 3, added: 2, already: 1, skipped: 0, balance_paise: "5750", unclear: [], unclear_count: 0, orders_added: 4, payments_added: 6, kept_balance: [{ id: "42", paise: "750" }], kept_balance_count: 1 });
    render(<ImportUsersModal bot={{ id: "b1", name: "Old shop" }} />);
    type(" postgresql://u:p@old.example/db ");
    fireEvent.click(screen.getByRole("button", { name: "Bring users" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", "/hosted-bots/b1/import-users", { body: { databaseUrl: "postgresql://u:p@old.example/db" } }));
    expect(await screen.findByText(/₹57.50/)).toBeTruthy();
    expect(screen.getByText(/4 old orders and 6 old payments/)).toBeTruthy();
    expect(screen.getByText(/42 ₹7.50/)).toBeTruthy();
    expect(screen.queryByLabelText("Old bot database address")).toBeNull();
  });
  it("sends a chosen backup file to that bot instead of an address", async () => {
    mocks.call.mockResolvedValue({ found: 1, added: 1, already: 0, skipped: 0, balance_paise: "100", unclear: [], unclear_count: 0 });
    render(<ImportUsersModal bot={{ id: "b1", name: "Old shop" }} />);
    fireEvent.change(screen.getByLabelText("Old bot backup file"), { target: { files: [new File(["SQLite"], "old.db")] } });
    fireEvent.click(screen.getByRole("button", { name: "Bring users" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", "/hosted-bots/b1/import-file", { body: { file: btoa("SQLite") } }));
  });
});
