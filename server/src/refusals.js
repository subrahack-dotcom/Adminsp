// Owner's rule (2026-12-20): an order's money goes back by itself only when the supplier's own answer clearly says
// "out of stock" or "insufficient balance". Any other answer, and no answer at all, leaves the order pending for a person to decide.
// This is the one place a supplier's words are read for that; the wording list is deliberately narrow.
const STOCK = /\b(out of stock|outofstock|stock out|sold out|no stock|stock (is )?(over|empty|finished|unavailable|not available)|(insufficient|not enough|no available) stock|add more stock|insufficient inventory|inventory unavailable|no keys? (available|left))\b/;
const BALANCE = /\b((insufficient|not enough|low|no) (wallet |account |api )?(balance|funds?|credits?)|(balance|credits?) (is |are )?(too low|low|insufficient|not enough))\b/;

/** 'stock', 'balance' or '' for the texts a supplier sent with a refusal (codes like OUT_OF_STOCK count too). */
export function refusalKind(...texts) {
  const said = texts.flat().filter(t => typeof t === 'string' || typeof t === 'number').join(' ').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!said) return '';
  return STOCK.test(said) ? 'stock' : BALANCE.test(said) ? 'balance' : '';
}
/** Every text of a refusal body worth reading: error.code/message, error, message, msg, code. */
export const refusalTexts = json => [json?.error?.code, json?.error?.message, json?.error, json?.message, json?.msg, json?.code, json?.reason];
