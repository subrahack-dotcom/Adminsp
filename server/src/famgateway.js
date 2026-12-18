import { PanelPayError as GatewayError } from './panelpay.js';

// famgateway.in for a hosted bot: the same calls the website's own Add Funds uses (see payments.js), but with the
// bot owner's key, so the money reaches the bot owner's account. Problems use the same codes as PanelPay.
const FAMGATEWAY = 'https://famgateway.in';
const toPaise = value => (/^\d{1,9}(\.\d{1,2})?$/.test(String(value ?? '')) ? Math.round(Number(value) * 100) : null);

/** Whole minutes until the gateway's "DD-MM-YYYY HH:MM:SS" India time, or 10 when it cannot be read. */
function minutesLeft(text, now = Date.now()) {
  const m = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(String(text ?? ''));
  const left = m ? Math.floor((new Date(`${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:${m[6]}+05:30`).getTime() - now) / 60000) : NaN;
  return left >= 1 ? Math.min(60, left) : 10;
}

export function createFamGateway(key, fetcher) {
  async function call(url, init) {
    let response;
    try { response = await fetcher(url, { ...init, headers: { ...(init.headers ?? {}), 'X-Api-Key': key }, signal: AbortSignal.timeout(15000) }); }
    catch { throw new GatewayError('unreachable', 'the gateway did not answer'); }
    if (response.status === 401 || response.status === 403) throw new GatewayError('bad_key');
    const body = await response.json().catch(() => null);
    if (!response.ok || !body || typeof body !== 'object') throw new GatewayError(response.status >= 500 ? 'unreachable' : 'bad_reply', `the gateway answered ${response.status}`);
    return body;
  }
  return {
    // The gateway may ask for a slightly different amount (`payable_amount`); that is what the customer pays and is credited.
    async create(amountPaise) {
      const body = await call(`${FAMGATEWAY}/api/create-order`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amount: Number(amountPaise) / 100 }) });
      const d = body.data && typeof body.data === 'object' ? body.data : {};
      if (body.status !== 'success') {
        const said = [body.message, body.error].filter(v => typeof v === 'string').join(' · ').replace(/\s+/g, ' ').slice(0, 200);
        throw new GatewayError(/api.?key|unauthori[sz]ed|invalid key/i.test(said) ? 'bad_key' : 'bad_reply', `the gateway refused the order${said ? `: ${said}` : ''}`);
      }
      const id = String(d.order_id ?? ''); const paise = toPaise(d.payable_amount ?? d.amount);
      const upi = /^upi:\/\/pay\/?\?[^\s]{1,1500}$/i.test(String(d.upi_intent ?? '')) ? String(d.upi_intent) : '';
      const missing = !/^[A-Za-z0-9_-]{4,64}$/.test(id) ? 'no order id' : !paise ? 'no amount to pay' : !upi ? 'no UPI link' : '';
      if (missing) throw new GatewayError('bad_reply', `${missing} in the gateway reply; reply fields: ${Object.keys(d).slice(0, 25).join(', ').slice(0, 300)}`);
      return { orderId: id, amountPaise: paise, paymentUrl: '', upiLink: upi, note: '', minutes: minutesLeft(d.expires_at_ist) };
    },
    // 'paid' only when the gateway reports success with a bank reference, for this amount.
    async check(id, amountPaise) {
      const body = await call(`${FAMGATEWAY}/api/verify-order.php?api_key=${encodeURIComponent(key)}&order_id=${encodeURIComponent(id)}`, { method: 'GET' });
      const d = body.data && typeof body.data === 'object' ? body.data : body;
      const status = String(d.status ?? d.payment_status ?? '').toLowerCase();
      const amount = d.payable_amount ?? d.amount;
      const sameOrder = d.order_id === undefined || String(d.order_id) === String(id);
      if (['success', 'paid', 'completed'].includes(status) && (d.utr ?? d.transaction_id) && sameOrder && (amount === undefined || toPaise(amount) === Number(amountPaise))) return 'paid';
      return ['expired', 'cancelled', 'failed'].includes(status) ? 'expired' : 'pending';
    },
  };
}
