// "What is the text of Cloudkill?": spell text by name. The party's own sheets come first: a v5 sheet
// embeds the full definition of every spell on it, so that is quick and says who has it. The whole
// compendium is searched only when no sheet has that exact name.

import { getCharacter, getCampaignCharacters } from "./dndbeyond.js";
import { characterSpells, renderSpell, type SpellText } from "./ddb-sheet.js";
import { compendiumSpells } from "./ddb-compendium.js";
import { exactMatches, nearNames, normalizeName, partialMatches } from "./name-match.js";

const SHEET_TTL_MS = 5 * 60_000;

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

export interface SpellHolder { characterId: number; name: string; source: string; prepared: boolean }
export interface SpellLookup {
  query: string;
  match: "exact" | "partial" | "none";
  /** One entry per version: the party may hold both the 2014 and 2024 text of a spell. */
  spells: Array<SpellText & { onSheets: SpellHolder[] }>;
  /** Names to choose from: too many partial matches, or near misses when nothing matched. */
  suggestions?: string[];
  sheetsSearched: number;
  /** Set once the whole compendium was searched too, which happens when no sheet has the exact name. */
  compendiumSearched?: true;
  /** The compendium was needed but could not be read, so a miss only covers the party's sheets. */
  compendiumError?: string;
  /** Sheets that could not be read. A miss is not conclusive while any are listed. */
  unreadable?: Array<{ characterId: number; name: string; error: string }>;
}

/** Without a campaignId only the compendium is searched. */
export async function lookupSpell(name: string, campaignId?: string): Promise<SpellLookup> {
  if (!normalizeName(name)) throw new Error("beyond-mcp: spell name has no letters or digits to search for");
  const roster = campaignId ? await getCampaignCharacters(campaignId) : [];
  if (campaignId && !roster.length) throw new Error(`beyond-mcp: campaign ${campaignId} has no characters to search`);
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
  if (roster.length && unreadable.length === roster.length) throw (results[0] as PromiseRejectedResult).reason;

  const party = [...byId.values()];
  const base = { query: name, sheetsSearched: roster.length - unreadable.length, ...(unreadable.length ? { unreadable } : {}) };
  const onSheet = exactMatches(party, name);
  if (onSheet.length) return { ...base, match: "exact", spells: onSheet };

  const { spells: compendium, ...searched } = await compendiumSpells().then(
    (spells) => ({ spells: spells.filter((s) => !byId.has(s.id)).map((s) => ({ ...s, onSheets: [] as SpellHolder[] })), compendiumSearched: true as const }),
    (e: Error) => { if (!roster.length) throw e; return { spells: [], compendiumError: e.message }; },
  );
  const exact = exactMatches(compendium, name);
  if (exact.length) return { ...base, ...searched, match: "exact", spells: exact };

  // A partial match someone in the party has is the likelier meaning than one nobody does.
  for (const pool of [party, [...party, ...compendium]]) {
    const { hits, names } = partialMatches(pool, name);
    if (hits.length) return { ...base, ...searched, match: "partial", spells: hits };
    if (names.length) return { ...base, ...searched, match: "partial", spells: [], suggestions: names.slice(0, 40) };
  }
  return { ...base, ...searched, match: "none", spells: [], suggestions: nearNames([...party, ...compendium], name) };
}
