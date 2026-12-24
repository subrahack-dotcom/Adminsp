// Owner's rule (2026-12-20): an order's money goes back by itself only when the supplier's own answer clearly says
// "out of stock" or "insufficient balance". Any other answer, and no answer at all, leaves the order pending for a person to decide.
// This is the one place a supplier's words are read for that; the wording list is deliberately narrow.
const STOCK = /\b(out of stock|outofstock|stock out|sold out|no stock|stock (is )?(over|empty|finished|unavailable|not available)|(insufficient|not enough|no available) stock|add more stock|insufficient inventory|inventory unavailable|no keys? (available|left))\b/;
// Owner's rule (2026-12-23): the supplier's "Key service is temporarily unavailable. Please try again in a few minutes." is refunded by
// itself as well, whatever HTTP status it comes with: the supplier says itself that no key was made.
const DOWN = /\bkey service is temporarily unavailable\b/;
const BALANCE = /\b((insufficient|not enough|low|no) (wallet |account |api )?(balance|funds?|credits?)|(balance|credits?) (is |are )?(too low|low|insufficient|not enough))\b/;

/** 'stock', 'balance', 'unavailable' or '' for the texts a supplier sent with a refusal (codes like OUT_OF_STOCK count too). */
export function refusalKind(...texts) {
  const said = texts.flat().filter(t => typeof t === 'string' || typeof t === 'number').join(' ').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!said) return '';
  return STOCK.test(said) ? 'stock' : BALANCE.test(said) ? 'balance' : DOWN.test(said) ? 'unavailable' : '';
}
/** Every text of a refusal body worth reading: error.code/message, error, message, msg, code. */
export const refusalTexts = json => [json?.error?.code, json?.error?.message, json?.error, json?.message, json?.msg, json?.code, json?.reason];
/** The supplier's own sentence in a refusal body, as one tidy line ('' when it sent none). */
export function refusalMessage(json) {
  const said = [json?.error?.message, json?.error, json?.message, json?.msg].find(v => typeof v === 'string' && v.trim());
  return said ? said.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
}
/**
 * Owner's rule (2026-12-23): the main admin and the bot owner are shown the supplier's exact answer (order's waiting reason, bot log,
 * admin alerts), except "insufficient balance". Buyers and bot customers never see it. Returns the text that may be kept, or ''.
 */
export const shownRefusal = (kind, message) => (kind === 'balance' || refusalKind(message) === 'balance' ? '' : String(message ?? '').replace(/\s+/g, ' ').trim().slice(0, 300));
