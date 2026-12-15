// The UPI QR a customer scans to pay, as a PNG picture Telegram can show (Telegram does not accept the gateway's SVG).
import QRCode from 'qrcode';

export const qrPng = text => QRCode.toBuffer(String(text), { type: 'png', width: 720, margin: 3, errorCorrectionLevel: 'M' });
