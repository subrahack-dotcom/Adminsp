// Keeps the connection to Telegram open between messages. Node closes an unused connection after 4 seconds, so a bot that
// was quiet for a moment paid a full new handshake (several trips to Telegram) before every answer. Used for Telegram only:
// suppliers and payment gateways keep Node's short default, so a purchase is never sent down a connection the other side
// may already have closed.
import { createRequire } from 'node:module';
import { Agent } from 'undici';

const major = version => String(version ?? '').split('.')[0];
let agent;   // undefined = not decided yet, null = not usable here

export function telegramDispatcher() {
  if (agent !== undefined) return agent;
  try {
    // Node's own fetch only accepts an Agent of the same undici generation it was built with (Node 22 = undici 6).
    const mine = createRequire(import.meta.url)('undici/package.json').version;
    agent = major(mine) === major(process.versions.undici) ? new Agent({ keepAliveTimeout: 60000, keepAliveMaxTimeout: 60000, connect: { timeout: 8000 } }) : null;
  } catch { agent = null; }
  return agent;
}
