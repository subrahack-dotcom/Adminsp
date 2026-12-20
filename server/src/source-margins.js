import { z } from 'zod';

const part = { pct: z.number().min(0).max(1000), fixed: z.number().min(0).max(1000000) };
const tierSchema = z.object(part).strict();
// One margin holds three: the user's (pct, fixed) and, when the admin saved them, the reseller's and the pro reseller's.
// A missing tier means "leave that tier's price as it is" (margins saved before tiers existed).
export const TIERS = ['reseller', 'pro'];
export const tiersSchema = z.object({ reseller: tierSchema.optional(), pro: tierSchema.optional() }).strict();
export const marginSchema = z.object({ ...part, reseller: tierSchema.optional(), pro: tierSchema.optional() }).strict();
export const durationMarginsSchema = z.record(z.string().min(1).max(100), marginSchema).refine(v => Object.keys(v).length <= 1000);

// Canonical elapsed minutes merge spelling variants and equivalent durations; unknown labels remain separate.
export function durationGroup(label) {
  const text = String(label).trim().toLowerCase().replace(/\s+/g, ' ');
  const match = /^(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks)$/.exec(text);
  if (!match || Number(match[1]) <= 0) return { key: `label:${text}`, label: String(label).trim(), minutes: null };
  const unit = match[2];
  const minutes = Number(match[1]) * (/^(h|hr|hour)/.test(unit) ? 60 : /^(d|day)/.test(unit) ? 1440 : /^(w|week)/.test(unit) ? 10080 : 1);
  const days = minutes / 1440, hours = minutes / 60;
  const name = Number.isInteger(days) ? `${days} Day${days === 1 ? '' : 's'}` : Number.isInteger(hours) ? `${hours} Hour${hours === 1 ? '' : 's'}` : `${minutes} Minutes`;
  return { key: `minutes:${minutes}`, label: name, minutes };
}

// A supplier's duration name in a tidy spelling ("7 DaYs" -> "7 Days", "1 days" -> "1 Day", "LiFeTime" -> "Lifetime").
// Only the shown label: the supplier's own text stays in source_plan_id, and durationGroup gives both spellings the same key.
const UNIT_NAMES = { m: 'Minute', min: 'Minute', mins: 'Minute', minute: 'Minute', minutes: 'Minute', h: 'Hour', hr: 'Hour', hrs: 'Hour', hour: 'Hour', hours: 'Hour', d: 'Day', day: 'Day', days: 'Day', w: 'Week', week: 'Week', weeks: 'Week' };
export function neatDuration(label) {
  const text = String(label).trim().replace(/\s+/g, ' ');
  const match = /^(\d+(?:\.\d+)?) ?([a-z]+)$/i.exec(text);
  const unit = match ? UNIT_NAMES[match[2].toLowerCase()] : undefined;
  if (unit && Number(match[1]) > 0) return `${match[1]} ${unit}${Number(match[1]) === 1 ? '' : 's'}`;
  // Any other word in mixed capitals is only re-capitalised, so its margin group stays the same.
  return text.replace(/[A-Za-z]+/g, word => (word === word.toLowerCase() || word === word.toUpperCase() || word === word[0].toUpperCase() + word.slice(1).toLowerCase() ? word : word[0].toUpperCase() + word.slice(1).toLowerCase()));
}

export function groupDurations(plans, margins = {}) {
  const groups = new Map();
  for (const plan of plans) {
    const group = durationGroup(plan.label);
    const row = groups.get(group.key) ?? { ...group, count: 0, margin: margins[group.key] ?? null };
    row.count++; groups.set(group.key, row);
  }
  return [...groups.values()].sort((a, b) => (a.minutes ?? Infinity) - (b.minutes ?? Infinity) || a.label.localeCompare(b.label));
}

// Exactly one level decides all three prices of a plan: its individual margin, else its duration margin, else the default.
// An individual margin is never mixed with the default, so changing the default cannot touch that plan.
export function marginFor(cfg, label, planId) {
  return cfg.planMargins?.[planId] ?? cfg.durationMargins?.[durationGroup(label).key] ?? { pct: cfg.pct, fixed: cfg.fixed, ...(cfg.tiers ?? {}) };
}