import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFetch } from './net.js';

// PanelPay (the owner's own gateway). Documentation: https://panelpaygateway.vercel.app/documentation
const PANELPAY_HOST = 'https://panlpe-production.up.railway.app';
export const PANELPAY_API = `${PANELPAY_HOST}/api/public/v1`;
const MAX_AGE_SECONDS = 300;

/**
 * True only for a callback PanelPay really sent: the signature is the hex HMAC-SHA256 of
 * `X-PanelPay-Timestamp + "." + raw body` under the endpoint secret, and a timestamp more
 * than five minutes away from now is refused so a captured request cannot be replayed later.
 */
export function isFromPanelPay(rawBody, { timestamp, signature }, secret, now = Date.now()) {
  if (!secret || !/^\d{1,13}$/.test(String(timestamp ?? ''))) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > MAX_AGE_SECONDS) return false;
  const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
  const got = String(signature ?? '').toLowerCase();
  return got.length === expected.length && timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

export class PanelPayError extends Error {
  // `detail` is a short line for the shop owner's own log: what the gateway answered, never the API key.
  constructor(code, detail = '') { super(`PanelPay ${code}`); this.code = code; this.detail = detail; }   // 'bad_key' | 'unreachable' | 'bad_reply' | 'busy'
}
/**
 * Why a call to a gateway got no answer at all, short and safe for the shop owner's log and alerts: a timeout with the seconds
 * waited, or a connection problem with Node's own short code (ECONNRESET, ENOTFOUND…). The error's own message is never used:
 * it can carry the address that was asked, and famgateway.in's address carries the API key.
 */
export function failureDetail(error, timeoutMs) {
  const names = [error?.name, error?.cause?.name];
  const codes = [error?.code, error?.cause?.code].filter(v => typeof v === 'string' && /^[A-Z][A-Z0-9_]{2,40}$/.test(v));
  if (names.includes('TimeoutError') || codes.some(c => c === 'ETIMEDOUT' || c.endsWith('_TIMEOUT'))) return `the gateway did not answer within ${Math.round(Number(timeoutMs) / 1000)} seconds (timeout${codes[0] ? `, ${codes[0]}` : ''})`;
  if (names.includes('AbortError')) return 'the request to the gateway was stopped before it answered';
  return codes[0] ? `could not connect to the gateway (network error ${codes[0]})` : 'could not connect to the gateway (network error)';
}
// A question about an order waits this long for the gateway (owner's rule 2026-12-29: slow answers were being counted as none).
export const CHECK_TIMEOUT_MS = 25000;
const rupeeText = paise => (Number(paise) / 100).toFixed(2);
const toPaise = value => (/^\d{1,9}(\.\d{1,2})?$/.test(String(value ?? '')) ? Math.round(Number(value) * 100) : null);

/**
 * Compares the amounts a captured order's reply names (`amount`, `payable_amount`) with the amount asked, in paise:
 * 'match' only when at least one can be read and every one read is exactly the amount asked; else 'no_amount' or 'amount_mismatch'.
 */
export function amountVerdict(order, amountPaise) {
  const named = [order?.amount, order?.payable_amount].filter(v => v !== undefined && v !== null && v !== '');
  const seen = named.map(toPaise);
  if (!seen.length || seen.some(v => v === null)) return 'no_amount';
  const asked = Number(amountPaise);
  return Number.isSafeInteger(asked) && asked > 0 && seen.every(v => v === asked) ? 'match' : 'amount_mismatch';
}
// Orders already reported in the log, so a payment that is asked about every few seconds is logged once.
const warned = new Set();

/**
 * Orders on one PanelPay account (the key decides whose FamPay receives the money).
 * The documentation names `payment_url`, the `ord_…` id and the words "captured" and `late_payment`, and says a
 * reply carries a UPI link without naming its field, so the link is recognised by its `upi://pay?` shape wherever it sits.
 * Nothing else in a reply is relied on. Whatever cannot be read is treated as "not paid", never as paid.
 */
export function createPanelPay(key, fetcher) {
  async function call(path, init = {}, timeout = 15000) {
    let response;
    // A question about an order (no method = GET) goes down the kept-open connection; creating an order never does.
    const ask = init.method && init.method !== 'GET' ? fetcher : (url, options) => readFetch(fetcher, url, options);
    try { response = await ask(`${PANELPAY_API}${path}`, { ...init, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(timeout) }); }
    catch (error) { throw new PanelPayError('unreachable', failureDetail(error, timeout)); }
    if (response.status === 401 || response.status === 403) throw new PanelPayError('bad_key');
    const body = await response.json().catch(() => null);
    if (!response.ok || !body || typeof body !== 'object') {
      const said = [body?.code, body?.error, body?.message].filter(v => typeof v === 'string').join(' · ').replace(/\s+/g, ' ').slice(0, 200);
      throw new PanelPayError(response.status === 409 ? 'busy' : response.status >= 500 ? 'unreachable' : 'bad_reply', `the gateway answered ${response.status}${said ? `: ${said}` : ''}`);
    }
    const inner = body.data ?? body.order;
    return inner && typeof inner === 'object' ? inner : body;
  }
  // The first `upi://pay?…` text anywhere in the reply (a few levels deep), or ''.
  const upiLink = (value, depth = 0) => {
    if (typeof value === 'string') return /^upi:\/\/pay\/?\?[^\s]{1,1500}$/i.test(value) ? value : '';
    if (!value || typeof value !== 'object' || depth > 3) return '';
    for (const inner of Object.values(value)) { const found = upiLink(inner, depth + 1); if (found) return found; }
    return '';
  };
  const isOrderId = v => /^ord_[A-Za-z0-9_-]{1,70}$/.test(v);
  // The order's id: the usual fields first, else the first `ord_…` text in the reply.
  const orderId = o => [o.order_id, o.id, ...Object.values(o)].filter(v => typeof v === 'string').find(isOrderId);
  // Field names only (never values), so the owner's log shows what the gateway sent without exposing anything.
  const fields = o => `reply fields: ${Object.keys(o).slice(0, 25).join(', ').slice(0, 300)}`;
  return {
    async create(amountPaise, reference) {
      const o = await call('/orders', { method: 'POST', body: JSON.stringify({ amount: rupeeText(amountPaise), order_reference: reference }) });
      const id = orderId(o); let upi = upiLink(o);
      // The gateway's own payment page reads the order's UPI link (`upi_link`) from here; it needs no key.
      if (id && !upi) {
        try {
          const page = await fetcher(`${PANELPAY_HOST}/api/checkout/${encodeURIComponent(id)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(10000) });
          upi = upiLink(await page.json().catch(() => null));
        } catch { /* no QR then; the payment page link still works */ }
      }
      const url = /^https:\/\/[^\s]{1,1000}$/.test(String(o.payment_url ?? '')) ? String(o.payment_url) : '';
      if (!id || (!url && !upi)) throw new PanelPayError('bad_reply', `${id ? 'no payment link or UPI link' : 'no order id'} in the gateway reply; ${fields(o)}`);
      return { orderId: id, paymentUrl: url, upiLink: upi, note: upi ? '' : `no UPI link in the gateway reply; ${fields(o)}` };
    },
    // 'paid' only when the gateway says the order was captured, for this order, and names exactly this amount.
    // Owner's rule (2026-12-21): a reply without a readable amount is never paid; the payment waits and the owner's log says why.
    async check(id, amountPaise) {
      const o = await call(`/orders/${encodeURIComponent(id)}`, {}, CHECK_TIMEOUT_MS);   // a slow answer is waited for; a check that ends unanswered is asked again
      const status = String(o.status ?? '').toLowerCase();
      if ((status === 'captured' || status === 'paid') && orderId(o) === id) {
        const verdict = amountVerdict(o, amountPaise);
        if (verdict === 'match') return 'paid';
        if (!warned.has(id)) { if (warned.size >= 500) warned.clear(); warned.add(id); console.error(`panelpay_${verdict} order=${id}; ${fields(o)}`); }
        return 'pending';
      }
      return ['expired', 'late_payment', 'cancelled', 'failed'].includes(status) ? 'expired' : 'pending';
    },
  };
}
