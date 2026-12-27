import { afterEach, describe, expect, it, vi } from "vitest";
import { GroqError, groqFailureText, streamGroq } from "@/lib/groq.server";

const sse = (...chunks: string[]) => new Response(new ReadableStream<Uint8Array>({ start(c) { for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk)); c.close(); } }));
const data = (delta: unknown) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;

describe("Groq answers", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("joins the text and the pieces of a tool call, even when a line is split between two packets", async () => {
    vi.stubEnv("GROQ_API_KEY", "test-key");
    const whole = data({ content: "Dekh " }) + data({ content: "raha hu" }) + data({ tool_calls: [{ index: 0, id: "c1", function: { name: "find_products", arguments: '{"sea' } }] }) + data({ tool_calls: [{ index: 0, function: { arguments: 'rch":"vpn"}' } }] }) + "data: [DONE]\n\n";
    const said: string[] = [];
    const fetcher = vi.fn<typeof fetch>(async () => sse(whole.slice(0, 37), whole.slice(37)));
    const result = await streamGroq({ messages: [{ role: "user", content: "vpn" }], tools: [], onText: (t) => said.push(t), fetcher });
    expect(said.join("")).toBe("Dekh raha hu");
    expect(result.calls).toEqual([{ id: "c1", type: "function", function: { name: "find_products", arguments: '{"search":"vpn"}' } }]);
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("authorization")).toBe("Bearer test-key");
  });

  it("asks nothing of Groq without a saved key, and says so", async () => {
    vi.stubEnv("GROQ_API_KEY", "");
    const fetcher = vi.fn<typeof fetch>();
    const failed = await streamGroq({ messages: [], tools: [], onText: () => {}, fetcher }).catch((e: unknown) => e);
    expect(fetcher).not.toHaveBeenCalled();
    expect(groqFailureText(failed)).toContain("GROQ_API_KEY");
  });

  it("names a reached limit and a refused key", async () => {
    vi.stubEnv("GROQ_API_KEY", "test-key");
    const failed = await streamGroq({ messages: [], tools: [], onText: () => {}, fetcher: async () => new Response("slow down", { status: 429 }) }).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(GroqError);
    expect(groqFailureText(failed)).toContain("Wait a minute");
    expect(groqFailureText(new GroqError(401, ""))).toContain("did not accept the key");
  });
});
