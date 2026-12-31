import { isRecord } from "./json";
import { SAMPLE_READ_ONLY, type SampleView } from "./sample";

type Sample = { capturedAt: string; answers: Record<string, unknown> };
export type SampleResult = { ok: true; json: string } | { ok: false; status: number; error: string };
type SampleRequest = { view: SampleView; method: string; path: string; query?: Record<string, string> | undefined };

// Answers of the real API server (server/) for a made-up shop, saved once; see "Sample view" in AGENTS.md.
async function load(view: SampleView): Promise<Sample> {
  return view === "admin" ? (await import("./sample/admin.json")).default : (await import("./sample/seller.json")).default;
}

const DATES = /\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+Z)?/g;
/** Moves every saved time forward by the age of the sample, so "today" in it stays today. */
export function freshDates(json: string, capturedAt: string, now: number): string {
  const age = now - Date.parse(capturedAt);
  return json.replace(DATES, (text) => {
    const iso = new Date(Date.parse(text.endsWith("Z") ? text : `${text.replace(" ", "T")}Z`) + age).toISOString();
    return text.endsWith("Z") ? iso : iso.slice(0, 19).replace("T", text.charAt(10));
  });
}

/** A list answers its search box, status filter and page buttons like the real one. */
export function narrowed(answer: unknown, query: Record<string, string> = {}): unknown {
  if (!isRecord(answer) || !Array.isArray(answer["data"])) return answer;
  const all: unknown[] = answer["data"];
  const words = (query["q"] ?? "").toLowerCase(), status = query["status"], parent = query["parent"];
  const rows = all.filter((row) => isRecord(row) && (!words || JSON.stringify(row).toLowerCase().includes(words)) && (!status || !("status" in row) || row["status"] === status) && (!parent || row["parent_id"] === parent) && (query["hidden"] !== "yes" || row["active"] === false) && (!query["source"] || row["source"] === query["source"]));
  return { ...answer, ...("total" in answer ? { total: rows.length } : {}), data: Number(query["page"] ?? 1) > 1 ? [] : rows };
}

export async function readSample({ view, method, path, query }: SampleRequest): Promise<SampleResult> {
  if (method !== "GET") return { ok: false, status: 409, error: SAMPLE_READ_ONLY };
  const { capturedAt, answers } = await load(view);
  const answer = answers[path];
  if (answer === undefined) return { ok: false, status: 404, error: "This is not part of the sample view." };
  return { ok: true, json: freshDates(JSON.stringify(narrowed(answer, query)), capturedAt, Date.now()) };
}
