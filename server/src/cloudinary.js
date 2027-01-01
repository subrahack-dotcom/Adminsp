// The owner's own Cloudinary account: where the picture above a purchase message is kept (bot/notice-image.js).
// CLOUDINARY_URL is the one line Cloudinary shows as "API environment variable": cloudinary://<key>:<secret>@<cloud name>.
// Errors and logs never contain the key or the secret.
import { createHash } from 'node:crypto';
import { ApiError } from './errors.js';

const FOLDER = 'purchase-banners';
/** The account to keep pictures in, or null when CLOUDINARY_URL is missing or not in Cloudinary's form. */
export function cloudinary(env = process.env, fetcher = fetch) {
  const m = /^cloudinary:\/\/([^:@/\s]+):([^:@/\s]+)@([A-Za-z0-9_-]+)\/?$/.exec(String(env.CLOUDINARY_URL ?? '').trim());
  if (!m) return null;
  const [, key, secret, cloud] = m;
  // Cloudinary's rule: every sent field except the file and the key, sorted, joined with &, then the secret, as SHA-1.
  const signed = fields => {
    const all = { ...fields, timestamp: String(Math.floor(Date.now() / 1000)) };
    const line = Object.keys(all).sort().map(k => `${k}=${all[k]}`).join('&');
    return { ...all, api_key: key, signature: createHash('sha1').update(line + secret).digest('hex') };
  };
  const post = async (action, fields, file) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(signed(fields))) form.append(k, v);
    if (file) form.append('file', new Blob([file.bytes], { type: file.type }), 'banner');
    let response;
    try { response = await fetcher(`https://api.cloudinary.com/v1_1/${cloud}/image/${action}`, { method: 'POST', body: form, signal: AbortSignal.timeout(20000) }); }
    catch { return { ok: false, data: null, why: 'Cloudinary could not be reached' }; }
    const data = await response.json().catch(() => null);
    return { ok: Boolean(response.ok), data, why: String(data?.error?.message ?? `Cloudinary answered ${response.status}`).slice(0, 300) };
  };
  return {
    /** Keeps the picture ({ bytes, type }) under `name` and returns where it is: { url, publicId }. Throws a 502 when Cloudinary does not take it. */
    async upload(picture, name) {
      const { ok, data, why } = await post('upload', { public_id: `${FOLDER}/${name}` }, picture);
      const url = String(data?.secure_url ?? ''), publicId = String(data?.public_id ?? '');
      if (!ok || !url.startsWith(`https://res.cloudinary.com/${cloud}/`) || url.length > 500 || !publicId || publicId.length > 300) {
        throw new ApiError(502, 'The image could not be saved. Try again.', `The image could not be saved: ${ok ? 'Cloudinary gave no address for it' : why}`);
      }
      return { url, publicId };
    },
    /** Erases a picture saved before. Never throws: a picture left behind costs nothing the shop depends on. */
    async destroy(publicId) {
      if (publicId) await post('destroy', { public_id: publicId }).catch(() => {});
    },
  };
}
