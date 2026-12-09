// Version tags of the projects Hangar is built on: "v1.7.0", "lists-v1.0.0", "tablet-2026.11.13-0029".
// Shared by Hangar and the update feed checker on jetliquid (tools/update-feed), so it has no imports.

// The numbers in a tag after its prefix ("console-v1.1.0" with "console-v" → [1, 1, 0]), or null
// when the tag isn't one of this prefix's versions ("v1.2" doesn't count as "tablet-…").
export function parseVersion(tag, prefix = '') {
  const name = String(tag ?? '');
  if (!name.startsWith(prefix)) return null;
  const rest = name.slice(prefix.length);
  if (!/^\d/.test(rest)) return null; // "v" also starts "very-old-tag"
  return rest.match(/\d+/g).map(Number);
}

// Negative when a is older than b (numbers compared in turn; a missing number counts as 0).
export function compareVersions(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

// This prefix's tags, newest first: [{ tag, version: [..], ...rest }].
export function sortTags(tags, prefix = '') {
  return tags
    .map((t) => (typeof t === 'string' ? { tag: t } : t))
    .map((t) => ({ ...t, version: parseVersion(t.tag, prefix) }))
    .filter((t) => t.version)
    .sort((a, b) => compareVersions(b.version, a.version));
}

// "lists-v1.0.0" → "1.0.0" (for people: the prefix is the repository's business).
export function shortVersion(tag, prefix = '') {
  const name = String(tag ?? '');
  if (/^[0-9a-f]{7,40}$/i.test(name)) return name.slice(0, 7); // a commit
  const rest = prefix && name.startsWith(prefix) ? name.slice(prefix.length) : name;
  return rest.replace(/^v(?=\d)/, '');
}

// Release versions as jET Releases lists them: "1.2.0", "v1.2.0", "0.4.0-dev.1". Negative when a is older
// than b. A pre-release ("-dev.1", "-rc.2") comes before its release; two pre-releases by their numbers.
export function compareRelease(a, b) {
  const split = (v) => {
    const [main, ...pre] = String(v ?? '').replace(/^v(?=\d)/, '').split('-');
    return { main: (main.match(/\d+/g) ?? []).map(Number), pre: pre.join('-') };
  };
  const x = split(a);
  const y = split(b);
  const d = compareVersions(x.main, y.main);
  if (d) return d;
  if (!x.pre !== !y.pre) return x.pre ? -1 : 1;
  return compareVersions((x.pre.match(/\d+/g) ?? []).map(Number), (y.pre.match(/\d+/g) ?? []).map(Number));
}
