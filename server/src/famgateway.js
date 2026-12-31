import { CHECK_TIMEOUT_MS, failureDetail, PanelPayError as GatewayError } from './panelpay.js';
import { readFetch } from './net.js';

// famgateway.in for a hosted bot: the same calls the website's own Add Funds uses (see payments.js), but with the
// bot owner's key, so the money reaches the bot owner's account. Problems use the same codes as PanelPay.
const FAMGATEWAY = 'https://famgateway.in';
// How long a question about an order waits for the gateway: 25 seconds, the same for both gateways (see panelpay.js).
export { CHECK_TIMEOUT_MS };
// The gateway's documentation shows an amount as "499.00", "499" or the number 499.00; all of them are read.
const toPaise = value => (/^\d{1,9}(\.\d{1,6})?$/.test(String(value ?? '').trim()) ? Math.round(Number(value) * 100) : null);
const rupeeText = paise => `₹${(Number(paise) / 100).toFixed(2)}`;
// What the gateway itself said in a failed answer, short and safe to show the bot owner (never the key).
const saidBy = body => (body && typeof body === 'object' ? [body.code, body.message, body.error].filter(v => typeof v === 'string').join(' · ').replace(/[<>&]/g, '').replace(/\s+/g, ' ').slice(0, 160) : '');

/** Whole minutes until the gateway's "DD-MM-YYYY HH:MM:SS" India time, or 10 when it cannot be read. */
function minutesLeft(text, now = Date.now()) {
  const m = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(String(text ?? ''));
  const left = m ? Math.floor((new Date(`${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:${m[6]}+05:30`).getTime() - now) / 60000) : NaN;
  return left >= 1 ? Math.min(60, left) : 10;
}

/**
 * The gateway's own payment page for one order, or '' when none is known. Owner's report (2026-12-22): UPI apps refuse a
 * payment opened from a bare `upi://` link on another website ("declined for security reasons"), while the gateway's own
 * page takes the same payment. A page address the reply names is used only when it is on famgateway.in; else the page is
 * built from the order id, as the owner's earlier bot did (`fg_…` ids only).
 */
export function famPayPage(reply, id) {
  const top = reply && typeof reply === 'object' ? reply : {};
  const d = top.data && typeof top.data === 'object' ? top.data : {};
  for (const name of ['checkout_url', 'checkoutUrl', 'payment_url', 'pay_url', 'pay_page', 'url']) {
    const value = d[name] ?? top[name];
    if (typeof value === 'string' && /^https:\/\/famgateway\.in\/[^\s]{1,900}$/.test(value)) return value;
  }
  return /^(fg_|FG)[A-Za-z0-9_-]{1,60}$/.test(String(id ?? '')) ? `${FAMGATEWAY}/pay.php?order_id=${encodeURIComponent(id)}` : '';
}

const PAID = ['success', 'paid', 'completed'];
const DEAD = ['expired', 'cancelled', 'failed'];
/**
 * Reads the gateway's answer about one order. Its documentation shows the order's fields either at the top of the
 * reply or under `data`, with the status in either place, so both are read. 'paid' needs every status in the reply
 * to say so and the very order that was asked about; anything unreadable is "not paid". Owner's report (2026-12-31): a
 * payment made from FamPay can have no UTR. A transaction id then stands for it; with neither, the order itself must say
 * paid (a status beside its order id, not only the reply's own "success").
 * `why` is set only when the gateway says paid and this server still does not accept it, so the owner is told the reason.
 * `amounts` are the amounts the reply names, in paise: the caller compares them with what it asked the customer to pay.
 */
export function readFamOrder(body, id) {
  const top = body && typeof body === 'object' ? body : {};
  const d = top.data && typeof top.data === 'object' ? top.data : {};
  const pick = name => d[name] ?? top[name];
  const statuses = [top.status, d.status, pick('payment_status')].filter(v => typeof v === 'string' && v).map(v => v.toLowerCase());
  // An empty "utr" counts as none, so the transaction id beside it is read.
  const reference = ['utr', 'transaction_id', 'txn_id'].map(name => String(pick(name) ?? '').trim()).find(Boolean) ?? '';
  const ownStatus = (d.order_id !== undefined ? [d.status, d.payment_status] : [top.status, top.payment_status]).some(v => typeof v === 'string' && v);
  const amounts = [pick('payable_amount'), pick('amount')].map(toPaise).filter(v => v !== null);
  const saysPaid = statuses.length > 0 && statuses.every(s => PAID.includes(s));
  const sameOrder = String(pick('order_id') ?? '') === String(id);
  const paid = saysPaid && sameOrder && (Boolean(reference) || ownStatus);
  const why = !saysPaid || paid ? '' : !sameOrder ? 'the gateway says paid, but for another order id' : 'the gateway says success but gives no status for the order and no bank reference (UTR) or transaction id';
  return { state: paid ? 'paid' : statuses.some(s => DEAD.includes(s)) ? 'expired' : 'pending', amounts, utr: reference.slice(0, 100), ...(why ? { why } : {}) };
}

export function createFamGateway(key, fetcher) {
  async function call(url, init, timeout = 15000) {
    let response;
    // A question about an order (GET) goes down the kept-open connection; creating an order never does.
    const ask = init.method === 'GET' ? (address, options) => readFetch(fetcher, address, options) : fetcher;
    try { response = await ask(url, { ...init, headers: { ...(init.headers ?? {}), 'X-Api-Key': key }, signal: AbortSignal.timeout(timeout) }); }
    catch (error) { throw new GatewayError('unreachable', failureDetail(error, timeout)); }
    // The gateway answers 408 for an order whose time to pay ran out: an ordinary unpaid ending, not a failure.
    if (response.status === 408 && init.method === 'GET') return { status: 'expired' };
    if (response.status === 401 || response.status === 403) throw new GatewayError('bad_key');
    // The gateway's documentation: an order must not be asked about more often than every 3 seconds, else it answers 429.
    if (response.status === 429 && init.method === 'GET') throw new GatewayError('limited', 'the gateway asked for slower checks (429)');
    const body = await response.json().catch(() => null);
    if (!response.ok || !body || typeof body !== 'object') { const said = saidBy(body); throw new GatewayError(response.status >= 500 ? 'unreachable' : 'bad_reply', `the gateway answered ${response.status}${said ? `: ${said}` : ''}`); }
    return body;
  }
  return {
    // The gateway may ask for a slightly different amount (`payable_amount`); that is what the customer pays and is credited.
    // `hook` (optional) is this server's address the gateway calls the moment the order is paid; see payHook in bot/runtime.js.
    async create(amountPaise, reference, hook = '') {
      const body = await call(`${FAMGATEWAY}/api/create-order`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amount: Number(amountPaise) / 100, ...(hook ? { webhook_url: hook } : {}) }) });
      const d = body.data && typeof body.data === 'object' ? body.data : {};
      if (body.status !== 'success') {
        const said = [body.message, body.error].filter(v => typeof v === 'string').join(' · ').replace(/\s+/g, ' ').slice(0, 200);
        throw new GatewayError(/api.?key|unauthori[sz]ed|invalid key/i.test(said) ? 'bad_key' : 'bad_reply', `the gateway refused the order${said ? `: ${said}` : ''}`);
      }
      const id = String(d.order_id ?? ''); const paise = toPaise(d.payable_amount ?? d.amount);
      const upi = /^upi:\/\/pay\/?\?[^\s]{1,1500}$/i.test(String(d.upi_intent ?? '')) ? String(d.upi_intent) : '';
      const missing = !/^[A-Za-z0-9_-]{4,64}$/.test(id) ? 'no order id' : !paise ? 'no amount to pay' : !upi ? 'no UPI link' : '';
      if (missing) throw new GatewayError('bad_reply', `${missing} in the gateway reply; reply fields: ${Object.keys(d).slice(0, 25).join(', ').slice(0, 300)}`);
      // `pageUrl` is kept apart from `paymentUrl`: only a hosted bot's Pay by link button uses it (see bot/deposits.js).
      return { orderId: id, amountPaise: paise, paymentUrl: '', pageUrl: famPayPage(body, id), upiLink: upi, note: '', minutes: minutesLeft(d.expires_at_ist) };
    },
    // 'paid' only when the gateway reports this very order as paid (readFamOrder) and exactly this amount.
    async check(id, amountPaise) { return (await this.inspect(id, amountPaise)).state; },
    // The same check with the reason: `why` says what stopped a payment the gateway calls paid from being accepted.
    async inspect(id, amountPaise) {
      const seen = readFamOrder(await call(`${FAMGATEWAY}/api/verify-order.php?api_key=${encodeURIComponent(key)}&order_id=${encodeURIComponent(id)}`, { method: 'GET' }, CHECK_TIMEOUT_MS), id);
      if (seen.state !== 'paid') return { state: seen.state, why: seen.why ?? '' };
      if (seen.amounts.includes(Number(amountPaise))) return { state: 'paid', why: '' };
      return { state: 'pending', why: seen.amounts.length ? `the gateway says ${seen.amounts.map(rupeeText).join(' / ')} was paid, the QR asked for ${rupeeText(amountPaise)}` : 'the gateway says paid but names no amount' };
    },
  };
}
