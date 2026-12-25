// A supplier's duration name in a tidy spelling ("7 DaYs" -> "7 Days", "1 days" -> "1 Day", "LiFeTime" -> "Lifetime").
// Only the shown label: the supplier's own text stays in source_plan_id.
const UNIT_NAMES = { m: 'Minute', min: 'Minute', mins: 'Minute', minute: 'Minute', minutes: 'Minute', h: 'Hour', hr: 'Hour', hrs: 'Hour', hour: 'Hour', hours: 'Hour', d: 'Day', day: 'Day', days: 'Day', w: 'Week', week: 'Week', weeks: 'Week' };
export function neatDuration(label) {
  const text = String(label).trim().replace(/\s+/g, ' ');
  const match = /^(\d+(?:\.\d+)?) ?([a-z]+)$/i.exec(text);
  const unit = match ? UNIT_NAMES[match[2].toLowerCase()] : undefined;
  if (unit && Number(match[1]) > 0) return `${match[1]} ${unit}${Number(match[1]) === 1 ? '' : 's'}`;
  // Any other word in mixed capitals is only re-capitalised, nothing else about it changes.
  return text.replace(/[A-Za-z]+/g, word => (word === word.toLowerCase() || word === word.toUpperCase() || word === word[0].toUpperCase() + word.slice(1).toLowerCase() ? word : word[0].toUpperCase() + word.slice(1).toLowerCase()));
}
