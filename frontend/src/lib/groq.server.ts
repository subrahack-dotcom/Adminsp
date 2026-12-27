// Groq's chat API, called with the owner's own key (GROQ_API_KEY). One call is one round of an answer: it streams the text
// as it is written and returns the tool calls the model asked for.
import { z } from "zod";

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
export const GROQ_DEFAULT_MODEL = "openai/gpt-oss-120b";

export type GroqCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type GroqMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; tool_calls?: GroqCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
export type GroqTool = { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } };

/** `status` is Groq's HTTP status; 0 means the key is not saved. */
export class GroqError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "GroqError";
  }
}

const chunkSchema = z.object({
  error: z.object({ message: z.string().default("") }).nullish(),
  choices: z.array(z.object({
    delta: z.object({
      content: z.string().nullish(),
      tool_calls: z.array(z.object({ index: z.number().int().min(0).default(0), id: z.string().nullish(), function: z.object({ name: z.string().nullish(), arguments: z.string().nullish() }).nullish() })).nullish(),
    }).nullish(),
  })).default([]),
});

/** What the admin is told when Groq fails; Groq's own words stay in the server log. */
export function groqFailureText(error: unknown): string {
  if (!(error instanceof GroqError)) return "The assistant could not answer. Nothing was changed. Try again.";
  if (error.status === 0) return "The Groq key is not saved yet. Save GROQ_API_KEY in the project's secrets, then ask again.";
  if (error.status === 401 || error.status === 403) return "Groq did not accept the key. Save a working GROQ_API_KEY, then ask again.";
  if (error.status === 429) return "Groq's limit for this key is reached for now. Wait a minute and ask again.";
  if (error.status === 413) return "That was too much for Groq to read at once. Ask about fewer products at a time.";
  if (error.status === 404) return "The Groq model set for the assistant is not available. Remove GROQ_MODEL or set another model.";
  return "The assistant could not answer. Nothing was changed. Try again.";
}

export async function streamGroq(options: { messages: GroqMessage[]; tools: GroqTool[]; onText: (delta: string) => void; fetcher?: typeof fetch }): Promise<{ text: string; calls: GroqCall[] }> {
  const key = process.env["GROQ_API_KEY"];
  if (!key) throw new GroqError(0, "GROQ_API_KEY is not set");
  const model = process.env["GROQ_MODEL"]?.trim() || GROQ_DEFAULT_MODEL;
  const response = await (options.fetcher ?? fetch)(GROQ_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model, messages: options.messages, tools: options.tools, tool_choice: "auto", stream: true, temperature: 0.2 }),
  });
  if (!response.ok || !response.body) throw new GroqError(response.status, (await response.text().catch(() => "")).slice(0, 500));

  let text = "";
  const calls: GroqCall[] = [];
  const take = (line: string) => {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let json: unknown;
    try { json = JSON.parse(data); } catch { return; }
    const chunk = chunkSchema.safeParse(json);
    if (!chunk.success) return;
    if (chunk.data.error) throw new GroqError(500, chunk.data.error.message);
    for (const choice of chunk.data.choices) {
      const delta = choice.delta;
      if (!delta) continue;
      if (delta.content) { text += delta.content; options.onText(delta.content); }
      for (const part of delta.tool_calls ?? []) {
        const call = (calls[part.index] ??= { id: "", type: "function", function: { name: "", arguments: "" } });
        if (part.id) call.id = part.id;
        if (part.function?.name) call.function.name += part.function.name;
        if (part.function?.arguments) call.function.arguments += part.function.arguments;
      }
    }
  };

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    rest += done ? decoder.decode() : decoder.decode(value, { stream: true });
    const lines = rest.split("\n");
    rest = done ? "" : (lines.pop() ?? "");
    for (const line of lines) take(line.trim());
    if (done) break;
  }
  // A sparse index would leave holes; a call without a name cannot be run.
  return { text, calls: calls.filter((call) => call?.function.name).map((call, i) => ({ ...call, id: call.id || `call_${i}` })) };
}
