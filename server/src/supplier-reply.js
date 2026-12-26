// Owner's rule (2026-12-26): when an order gets no key, the main admin is shown what really came back from the supplier instead of a
// general "timeout": the HTTP status, how long it took and the answer as it was sent, or that nothing came back at all.
// These lines go to purchase_orders.supplier_reply, which only the main admin's order list reads (routes/orders.js).
const MAX = 600;
const took = started => `${((Date.now() - started) / 1000).toFixed(1)}s`;
/** One tidy line, with this shop's own supplier tokens removed in case the supplier echoes them. */
export function tidyReply(text, secrets = []) {
  let line = String(text ?? '').replace(/\s+/g, ' ').trim();
  for (const secret of secrets) if (typeof secret === 'string' && secret.length >= 6) line = line.split(secret).join('***');
  return line.slice(0, MAX);
}
/** The answer's body as text and, when it is JSON, as an object (`json` stays undefined when it is not). */
export async function readReply(response) {
  if (typeof response.text !== 'function') { try { const json = await response.json(); return { json, text: JSON.stringify(json) }; } catch { return { text: '' }; } }
  let text = ''; try { text = await response.text(); } catch { return { text: '' }; }
  try { return { json: JSON.parse(text), text }; } catch { return { text }; }
}
/** Nothing came back: a real timeout is told apart from a connection that failed. */
export function noReply(error, started) {
  const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
  const code = String(error?.cause?.code ?? error?.code ?? error?.cause?.message ?? error?.message ?? '').slice(0, 120);
  return timedOut ? `No reply: timed out after ${took(started)}` : `No reply: connection failed after ${took(started)}${code ? ` (${code})` : ''}`;
}
export const gotReply = (response, started, text, secrets, note = '') => tidyReply(`HTTP ${response.status} after ${took(started)}${note}: ${text || '(empty answer)'}`, secrets);
