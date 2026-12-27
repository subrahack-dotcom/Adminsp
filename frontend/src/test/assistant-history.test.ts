import { describe, expect, it } from "vitest";
import { historyOf, type ChatMessage } from "@/components/admin/assistant";

const offer = (status: "waiting" | "done" | "cancelled", result = "") => ({ id: "o1", title: "Alpha · 7 Days", lines: [], note: "", request: { method: "PUT" as const, path: "/margins/plans/a", body: { margins: null } }, status, result });
const answer = (status: "waiting" | "done" | "cancelled", result = ""): ChatMessage[] => [{ id: "m1", role: "assistant", text: "Card par confirm karein.", tools: [], offers: [offer(status, result)] }];

describe("What the assistant is told about its proposed changes", () => {
  it("a change counts as made only after the admin confirmed it", () => {
    expect(historyOf(answer("waiting"))[0]?.text).toContain("still waiting for the admin; nothing changed yet");
    expect(historyOf(answer("cancelled"))[0]?.text).toContain("CANCELLED it; nothing changed");
    expect(historyOf(answer("done", "1 plan got a new price (1 up, 0 down)."))[0]?.text).toContain("the admin CONFIRMED it. 1 plan got a new price");
  });
});
