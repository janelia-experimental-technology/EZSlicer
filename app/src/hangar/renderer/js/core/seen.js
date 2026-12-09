// What's new in a shared list since you last looked: entries teammates added or changed after
// you last left that list. Kept per PC in localStorage; it's only a convenience.
const KEY = (list) => `hangar.seen.${list}`;

function read(list) {
  try {
    return localStorage.getItem(KEY(list));
  } catch {
    return null;
  }
}

function write(list, iso) {
  try {
    localStorage.setItem(KEY(list), iso);
  } catch {
    // storage unavailable: everything just counts as seen
  }
}

// When you last looked at the list. The first time ever, that's now: the lists you start with
// aren't "new".
export function seenAt(list) {
  const at = read(list);
  if (at) return at;
  const now = new Date().toISOString();
  write(list, now);
  return now;
}

export function markSeen(list) {
  write(list, new Date().toISOString());
}

// Saves Hangar made itself, not a teammate ("Hangar (copied from this PC)", "Hangar: materials by species"
// from a migration): nothing new to look at.
export const byHangar = (who) => /^Hangar[\s:(]/.test(String(who ?? ''));

// 'new', 'updated' or null for one entry, as seen by `me`.
export function freshness(entry, seen, me) {
  if (!entry || !seen) return null;
  if (entry.createdAt > seen && entry.createdBy !== me) return 'new';
  if (entry.updatedAt > seen && entry.updatedBy !== me && !byHangar(entry.updatedBy)) return 'updated';
  return null;
}

export function unseenCount(rows, list, me) {
  const seen = seenAt(list);
  return rows.filter((r) => freshness(r, seen, me)).length;
}
