// "What is the text of Cloudkill?": spell text by name from the party's own sheets. A v5 sheet
// embeds the full definition of every spell on it, so anything a party member can cast is
// answerable with no compendium endpoint. Spells nobody carries are out of reach here (#7 phase 2).

import { getCharacter, getCampaignCharacters } from "./dndbeyond.js";
import { characterSpells, renderSpell, type SpellText } from "./ddb-sheet.js";

const SHEET_TTL_MS = 5 * 60_000;
const MAX_FULL_TEXT = 3;           // more distinct partial matches than this → names only
const MAX_SUGGESTIONS = 5;

// A cold lookup costs one sheet fetch per party member; repeats at the table should be instant.
// Only the spells are kept: a raw sheet is ~600 KB.
type Spells = ReturnType<typeof characterSpells>;
const cache = new Map<number, { at: number; spells: Promise<Spells> }>();
export function clearSheetCacheForTests(): void { cache.clear(); }

function sheetSpells(id: number): Promise<Spells> {
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < SHEET_TTL_MS) return hit.spells;
  const spells = getCharacter(id).then(characterSpells);
  cache.set(id, { at: Date.now(), spells });
  spells.catch(() => { if (cache.get(id)?.spells === spells) cache.delete(id); });   // never cache a failure
  return spells;
}

// Letters and digits only (any script), so "cloud kill" and "hunters mark" (often speech-to-text) match.
const normalize = (s: string) => s.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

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

export interface SpellHolder { characterId: number; name: string; source: string; prepared: boolean }
export interface SpellLookup {
  query: string;
  match: "exact" | "partial" | "none";
  /** One entry per version: the party may hold both the 2014 and 2024 text of a spell. */
  spells: Array<SpellText & { onSheets: SpellHolder[] }>;
  /** Names to choose from: too many partial matches, or near misses when nothing matched. */
  suggestions?: string[];
  sheetsSearched: number;
  /** Sheets that could not be read. A miss is not conclusive while any are listed. */
  unreadable?: Array<{ characterId: number; name: string; error: string }>;
}

export async function lookupSpell(name: string, campaignId: string): Promise<SpellLookup> {
  const want = normalize(name);
  if (!want) throw new Error("beyond-mcp: spell name has no letters or digits to search for");
  const roster = await getCampaignCharacters(campaignId);
  if (!roster.length) throw new Error(`beyond-mcp: campaign ${campaignId} has no characters to search`);
  const results = await Promise.allSettled(roster.map((c) => sheetSpells(c.id)));

  const byId = new Map<number, SpellText & { onSheets: SpellHolder[] }>();
  const unreadable: NonNullable<SpellLookup["unreadable"]> = [];
  results.forEach((r, i) => {
    const { id: characterId, characterName } = roster[i];
    if (r.status === "rejected") {
      unreadable.push({ characterId, name: characterName, error: (r.reason as Error).message });
      return;
    }
    for (const s of r.value) {
      let entry = byId.get(s.definition.id);
      if (!entry) byId.set(s.definition.id, entry = { ...renderSpell(s.definition), onSheets: [] });
      entry.onSheets.push({ characterId, name: characterName, source: s.source, prepared: s.prepared });
    }
  });
  // Every sheet failing is one outage (usually the cookie), not "no such spell".
  if (unreadable.length === roster.length) throw (results[0] as PromiseRejectedResult).reason;

  const all = [...byId.values()];
  const base = { query: name, sheetsSearched: roster.length - unreadable.length, ...(unreadable.length ? { unreadable } : {}) };
  const exact = all.filter((s) => normalize(s.name) === want);
  if (exact.length) return { ...base, match: "exact", spells: exact };

  const partial = all.filter((s) => normalize(s.name).includes(want));
  if (partial.length) {
    const names = [...new Set(partial.map((s) => s.name))].sort();
    return names.length <= MAX_FULL_TEXT
      ? { ...base, match: "partial", spells: partial }
      : { ...base, match: "partial", spells: [], suggestions: names };
  }

  const limit = Math.max(2, Math.floor(want.length / 3));
  const near = [...new Set(all.map((s) => s.name))]
    .map((n) => ({ n, d: editDistance(want, normalize(n)) }))
    .filter((x) => x.d <= limit)
    .sort((a, b) => a.d - b.d || a.n.localeCompare(b.n));
  return { ...base, match: "none", spells: [], suggestions: near.slice(0, MAX_SUGGESTIONS).map((x) => x.n) };
}
