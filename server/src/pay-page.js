// The page behind the "Pay by link" button under a bot's payment QR: Telegram buttons only open web addresses, so this page
// hands the customer over to their UPI app with the very same payment as the QR. It shows nothing but that payment's amount.
import { z } from 'zod';
import { isUpiLink } from './bot/deposits.js';
import { qrPng } from './bot/qr.js';

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const page = (title, inner, head = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">${head}<title>${esc(title)}</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0e1621;color:#fff;font-family:system-ui,sans-serif;text-align:center}main{padding:24px;max-width:360px}h1{font-size:20px}p{color:#b8c4d0;line-height:1.5}a{display:block;margin-top:20px;padding:16px;border-radius:12px;background:#22c55e;color:#04210f;font-weight:800;font-size:18px;text-decoration:none}img{display:block;width:240px;height:240px;margin:20px auto 0;border-radius:12px;background:#fff}a.save{background:#1f2c3a;color:#fff;font-size:16px}h2{font-size:16px;margin-top:28px}</style></head><body><main>${inner}</main></body></html>`;

export function payPage(pool) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const id = z.string().uuid().safeParse(req.params.id);
    const d = id.success ? (await pool.query("SELECT amount_paise,upi_link FROM bot_deposits WHERE id=$1 AND status='pending' AND expires_at>now()", [id.data])).rows[0] : null;
    if (!d || !isUpiLink(d.upi_link)) return res.status(404).type('html').send(page('Payment link expired', '<h1>⌛ This payment link has expired</h1><p>Nothing was charged. Go back to the bot and start the payment again to get a new one.</p>'));
    const amount = `₹${(Number(d.amount_paise) / 100).toFixed(2)}`;
    // Owner's report (2026-12-22): some UPI apps refuse a payment opened from a link ("declined for security reasons") when the
    // money goes to a personal UPI ID, and ask for the QR instead. So the page also carries the same QR with a way to save it for the app's "scan from gallery".
    const qr = `data:image/png;base64,${(await qrPng(d.upi_link)).toString('base64')}`;
    res.type('html').send(page(`Pay ${amount}`, `<h1>Pay ${esc(amount)}</h1><p>Tap the button to open your UPI app. Pay the exact amount, then go back to the bot: your payment is confirmed by itself.</p><a href="${esc(d.upi_link)}">Open UPI app</a>
<h2>UPI app refused the payment?</h2><p>Save this QR, then in your UPI app open the scanner and choose the QR from your gallery. It is the same payment.</p><img src="${qr}" alt="UPI QR for ${esc(amount)}"><a class="save" href="${qr}" download="upi-qr.png">Save QR</a>`,
      `<meta http-equiv="refresh" content="1;url=${esc(d.upi_link)}">`));
  };
}
