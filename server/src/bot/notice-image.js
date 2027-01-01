// The picture a bot owner may put above the purchase message, and the one place that sends a purchase message with or without it.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ApiError } from '../errors.js';
import { TelegramError } from './telegram.js';

/** The website makes a picture smaller before it sends it (src/lib/notice-image.ts): keep the two limits in step. */
export const MAX_IMAGE_BYTES = 700 * 1024;
/** The longest text Telegram allows under a picture; a longer message goes out as text, without the picture. */
export const MAX_CAPTION = 1024;

const imageSchema = z.object({ image: z.string().min(1).max(Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 4) }).strict();
/** The uploaded picture as bytes and its type, read from the file itself. Throws a 400 that says what to fix. */
export function cleanImage(input) {
  const { image } = imageSchema.parse(input);
  const bytes = /^[A-Za-z0-9+/]+={0,2}$/.test(image) ? Buffer.from(image, 'base64') : Buffer.alloc(0);
  if (bytes.length > MAX_IMAGE_BYTES) throw new ApiError(400, 'This image is too large');
  const type = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? 'image/jpeg' : bytes.length > 8 && bytes.toString('latin1', 0, 8) === '\x89PNG\r\n\x1a\n' ? 'image/png' : null;
  if (!type) throw new ApiError(400, 'Choose a JPG or PNG image');
  return { bytes, type };
}
export async function saveNoticeImage(pool, botId, { bytes, type }) {
  const id = randomUUID();
  await pool.query(`INSERT INTO bot_notice_images(bot_id,id,image,image_type) VALUES ($1,$2,$3,$4)
    ON CONFLICT(bot_id) DO UPDATE SET id=EXCLUDED.id,image=EXCLUDED.image,image_type=EXCLUDED.image_type,file_id='',created_at=now()`, [botId, id, bytes, type]);
  return id;
}
export const dropNoticeImage = (pool, botId) => pool.query('DELETE FROM bot_notice_images WHERE bot_id=$1', [botId]);
/** Names the saved picture ('' when there is none), so the screen knows whether to read it. */
export const noticeImageId = async (pool, botId) => (await pool.query('SELECT id FROM bot_notice_images WHERE bot_id=$1', [botId])).rows[0]?.id ?? '';
/** The picture as the screen shows it. */
export async function noticeImageView(pool, botId) {
  const row = (await pool.query('SELECT image,image_type FROM bot_notice_images WHERE bot_id=$1', [botId])).rows[0];
  return { image: row ? `data:${row.image_type};base64,${row.image.toString('base64')}` : '' };
}
/** The picture ready to be sent to one or many chats, or null. Load it once per list: every message of the list shares it. */
export async function loadNoticeImage(pool, botId) {
  const row = (await pool.query('SELECT id,image,file_id FROM bot_notice_images WHERE bot_id=$1', [botId])).rows[0];
  return row ? { botId, id: row.id, bytes: row.image, fileId: row.file_id, busy: null, refused: false } : null;
}

/** How long a text is for Telegram: a premium emoji written as {e<n>} counts as the emoji, not as its code. */
export const captionLength = text => String(text).replace(/\{e\d{1,6}\}/g, '⭐️').length;
// Telegram does not take the picture (or its saved name): the chat itself is fine.
const aboutPicture = error => error instanceof TelegramError && error.status === 400 && /photo|image|file|media/i.test(error.description);

/**
 * Sends one purchase message. `send(method, body)` calls Telegram for the bot and `message` is what noticeMessage made.
 * With a picture it goes above the text. The words always go out: a text too long for a picture, or a picture Telegram refuses,
 * is sent without it. Returns 'none' (no picture saved), 'sent', 'long' or 'refused'; any other problem throws, as for a plain text.
 */
export async function sendNoticeMessage(pool, send, message, picture) {
  const words = async outcome => { await send('sendMessage', message); return outcome; };
  if (!picture) return words('none');
  if (captionLength(message.text) > MAX_CAPTION) return words('long');
  const { text, link_preview_options: _noPreview, ...rest } = message;
  const photo = what => send('sendPhoto', { ...rest, photo: what, caption: text });
  for (;;) {
    // One upload at a time: the rest of a long list waits for it and then only names the picture.
    while (!picture.fileId && !picture.refused && picture.busy) await picture.busy;
    if (picture.refused) return words('refused');
    const known = picture.fileId;
    if (known) {
      try { await photo(known); return 'sent'; }
      catch (error) {
        if (!aboutPicture(error)) throw error;
        if (picture.fileId === known) picture.fileId = '';   // the name is no longer good (the bot's token changed): uploaded again
        continue;
      }
    }
    let free; picture.busy = new Promise(resolve => { free = resolve; });
    try {
      const sent = await photo(picture.bytes);
      const id = sent?.photo?.at?.(-1)?.file_id;
      if (typeof id === 'string' && id.length <= 300) {
        picture.fileId = id;
        await pool.query('UPDATE bot_notice_images SET file_id=$3 WHERE bot_id=$1 AND id=$2', [picture.botId, picture.id, id]).catch(() => {});
      }
      return 'sent';
    } catch (error) {
      if (!aboutPicture(error)) throw error;
      picture.refused = true;
    } finally { picture.busy = null; free(); }
  }
}
/** What the owner is told after a test that arrived without its picture, or ''. */
export const imageWarning = outcome => (outcome === 'long' ? `The message arrived without the image: Telegram allows at most ${MAX_CAPTION} characters under an image. Make the message shorter.`
  : outcome === 'refused' ? 'The message arrived without the image: Telegram did not accept the image there. Try another image, and check that the bot may send photos in that chat.' : '');
