// Keeps the connection to Telegram open between messages. Node closes an unused connection after 4 seconds, so a bot that
// was quiet for a moment paid a full new handshake (several trips to Telegram) before every answer. Used for Telegram only:
// suppliers and payment gateways keep Node's short default, so a purchase is never sent down a connection the other side
// may already have closed.
import { createRequire } from 'node:module';
import { Agent } from 'undici';

const major = version => String(version ?? '').split('.')[0];
function makeAgent(keepAlive) {
  try {
    // Node's own fetch only accepts an Agent of the same undici generation it was built with (Node 22 = undici 6).
    const mine = createRequire(import.meta.url)('undici/package.json').version;
    return major(mine) === major(process.versions.undici) ? new Agent({ keepAliveTimeout: keepAlive, keepAliveMaxTimeout: keepAlive, connect: { timeout: 8000 } }) : null;
  } catch { return null; }
}
let agent;   // undefined = not decided yet, null = not usable here
export function telegramDispatcher() {
  if (agent === undefined) agent = makeAgent(60000);
  return agent;
}

// Payment checks only (owner's request 2026-12-23: speed). A waiting payment is asked about every second, so the connection to the
// gateway stays open between two checks instead of being opened again each time. Only for questions that change nothing at the
// gateway (GET): an order or a purchase is still sent the old way.
export const READ_RETRY_WITHIN_MS = 1500;
let reader;
/**
 * `fetcher(url, init)` for a read-only question. With Node's own fetch the kept-open connection is used; when that fails at once
 * (the other side had closed it), the question is asked once more on a new connection. A stand-in fetcher (tests) is called as before.
 */
export async function readFetch(fetcher, url, init = {}, dispatcher = undefined) {
  if (dispatcher === undefined) dispatcher = fetcher === globalThis.fetch ? (reader === undefined ? (reader = makeAgent(30000)) : reader) : null;
  if (!dispatcher) return fetcher(url, init);
  const started = Date.now();
  try { return await fetcher(url, { ...init, dispatcher }); }
  catch (error) {
    if (Date.now() - started > READ_RETRY_WITHIN_MS) throw error;   // a real timeout is not waited for twice
    return fetcher(url, init);
  }
}
