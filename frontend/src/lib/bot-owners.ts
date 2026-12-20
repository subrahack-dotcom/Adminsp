// Extra owners of a hosted bot (Telegram IDs that get the bot's Admin Panel like the bot admin), as the website shows and edits them.
// The server checks the same rules again on save (`cleanOwners` in server/src/bot/owners.js); keep the two in step.
export type OwnersData = { admin_tg_id: string; ids: string[]; max: number };

const TG_ID = /^[1-9]\d{4,14}$/;

/** Why this typed ID cannot be added, in the owner's words, or null when it can. */
export function ownerProblem(typed: string, data: OwnersData): string | null {
  const id = typed.trim();
  if (!TG_ID.test(id)) return "Enter a numeric Telegram ID, like 5400113187";
  if (id === data.admin_tg_id) return "This ID is already the bot admin";
  if (data.ids.includes(id)) return "This ID is already an owner";
  if (data.ids.length >= data.max) return `At most ${data.max} extra owners`;
  return null;
}
