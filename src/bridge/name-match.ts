// Finding an entry by a name someone typed or said. Exact match, then partial, then near misses.

export const MAX_FULL_TEXT = 3;    // more distinct partial matches than this → names only
const MAX_SUGGESTIONS = 5;

// Letters and digits only (any script), so "cloud kill" and "hunters mark" (often speech-to-text)
// match. A glossary entry's kind ("Grappled [Condition]") is not part of its name.
export const normalizeName = (s: string) =>
  s.replace(/\s\[[^\]]*\]\s*$/, "").normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

const unique = (names: string[]) => [...new Set(names)];

export function exactMatches<T extends { name: string }>(entries: T[], query: string): T[] {
  const want = normalizeName(query);
  return entries.filter((e) => normalizeName(e.name) === want);
}

/** Entries whose name contains the query. `names` is set instead of `hits` when there are too many. */
export function partialMatches<T extends { name: string }>(entries: T[], query: string): { hits: T[]; names: string[] } {
  const want = normalizeName(query);
  const hits = entries.filter((e) => normalizeName(e.name).includes(want));
  const names = unique(hits.map((e) => e.name)).sort();
  return names.length > MAX_FULL_TEXT ? { hits: [], names } : { hits, names: [] };
}

export function nearNames(entries: Array<{ name: string }>, query: string): string[] {
  const want = normalizeName(query);
  const limit = Math.max(2, Math.floor(want.length / 3));
  return unique(entries.map((e) => e.name))
    .map((n) => ({ n, d: editDistance(want, normalizeName(n)) }))
    .filter((x) => x.d <= limit)
    .sort((a, b) => a.d - b.d || a.n.localeCompare(b.n))
    .slice(0, MAX_SUGGESTIONS).map((x) => x.n);
}
