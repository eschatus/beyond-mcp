// The compendium by name: every spell, feat, item, class feature, species trait and rule D&D Beyond
// serves this account, whether or not anyone in the party has it.
//
// character-service has no search, only whole lists (game-data/*, rule-data), and www serves the 2024
// rules glossary as one HTML page. So each kind is fetched once, reduced to plain text and kept in
// memory; the first lookup of a kind costs a second or two and the rest are instant. Nothing goes to
// disk: this is licensed book text.

import { rtRawFetch } from "./ddb-rt.js";
import { decodeEntities, htmlToText } from "./html.js";
import { renderSpell, type SpellText } from "./ddb-sheet.js";
import { exactMatches, nearNames, normalizeName, partialMatches } from "./name-match.js";

const SERVICE = "https://character-service.dndbeyond.com/character/v5";
const WWW = "https://www.dndbeyond.com";
const GLOSSARY = `${WWW}/sources/dnd/br-2024/rules-glossary`;
const TTL_MS = 6 * 60 * 60_000;
const PARALLEL = 6;
const MAX_EXACT_TEXT = 6;          // "Languages" is on a hundred species: past this, names only

export const KINDS = ["feat", "item", "feature", "trait", "rule"] as const;
export type Kind = (typeof KINDS)[number];

export interface CompendiumEntry {
  kind: Kind;
  name: string;
  from?: string;                   // the class, subclass or species it belongs to
  edition?: "5e" | "5.5e";         // absent when its sources don't say
  homebrew?: true;
  details?: string;                // an item's rarity, attunement, damage, …; a feat's prerequisite
  url?: string;
  text: string;
}

// --- fetching ---

async function serviceData(path: string): Promise<any> {
  const res = await rtRawFetch(`${SERVICE}/${path}`);
  if (!res.ok) throw new Error(`ddb-compendium: ${path} → ${res.status}`);
  const { data } = await res.json() as { data?: unknown };
  if (data == null) throw new Error(`ddb-compendium: ${path} answered without data`);
  return data;
}

async function gameData(path: string): Promise<any[]> {
  const data = await serviceData(`game-data/${path}${path.includes("?") ? "&" : "?"}sharingSetting=2`);
  if (!Array.isArray(data)) throw new Error(`ddb-compendium: game-data/${path} is not a list`);
  return data;
}

async function mapLimited<T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

const cache = new Map<string, { at: number; value: Promise<any> }>();
/** Forget every list. The homebrew writers call this, since those lists include the account's own creations. */
export function clearCompendium(): void { cache.clear(); }

function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = load();
  cache.set(key, { at: Date.now(), value });
  value.catch(() => { if (cache.get(key)?.value === value) cache.delete(key); });   // never cache a failure
  return value;
}

const classes = () => cached("classes", () => gameData("classes"));
const ruleData = () => cached("rule-data", () => serviceData("rule-data"));

// --- the kinds ---

/** Edition from an entry's sources: rule-data says which ruleset each book belongs to. */
async function editions(): Promise<(x: any) => CompendiumEntry["edition"]> {
  const rules = await ruleData();
  const label = new Map(((rules.rulesets ?? []) as any[]).map((r) => [r.id, r.name]));
  const bySource = new Map(((rules.sources ?? []) as any[]).map((s) => [s.id, label.get(s.rulesetId)]));
  return (x) => {
    const found = ((x?.sources ?? []) as any[]).map((s) => bySource.get(s.sourceId));
    return found.includes("5.5e") ? "5.5e" : found.includes("5e") ? "5e" : undefined;
  };
}

function entry(kind: Kind, def: any, extra: Partial<CompendiumEntry> = {}): CompendiumEntry {
  return {
    kind, name: decodeEntities(def.name ?? "").trim(),
    ...Object.fromEntries(Object.entries(extra).filter(([, v]) => v)),
    ...(def.isHomebrew ? { homebrew: true as const } : {}),
    ...(def.moreDetailsUrl ? { url: WWW + def.moreDetailsUrl } : {}),
    text: htmlToText(def.description),
  };
}

function itemDetails(i: any): string {
  return [
    i.magic ? [i.type, i.rarity].filter(Boolean).join(", ") : i.filterType,
    i.canAttune && `requires attunement${i.attunementDescription ? ` by ${htmlToText(i.attunementDescription)}` : ""}`,
    i.damage?.diceString && `${i.damage.diceString} ${i.damageType ?? ""}`.trim(),
    i.armorClass && `AC ${i.armorClass}`,
    i.properties?.length && (i.properties as any[]).map((p) => p.name + (p.notes ? ` (${p.notes})` : "")).join(", "),
    i.weight && `${i.weight} lb.`,
    !i.magic && i.cost && `${i.cost} gp`,
  ].filter(Boolean).join("; ");
}

async function features(): Promise<CompendiumEntry[]> {
  const [base, edition] = await Promise.all([classes(), editions()]);
  const subs = await mapLimited(base, async (c) =>
    (await gameData(`subclasses?baseClassId=${c.id}`)).map((s) => ({ ...s, from: `${s.name} (${c.name})` })));
  const seen = new Set<number>();  // a subclass repeats its base class's features
  return [...base.map((c) => ({ ...c, from: c.name })), ...subs.flat()].flatMap((owner) =>
    ((owner.classFeatures ?? []) as any[]).filter((f) => !seen.has(f.id) && seen.add(f.id)).map((f) =>
      entry("feature", { ...f, isHomebrew: owner.isHomebrew }, {
        from: owner.from, edition: edition(owner), details: f.requiredLevel ? `level ${f.requiredLevel}` : "",
      })));
}

/** The glossary's entries: each `<h3 id>` heading and what follows it, up to the next heading. */
export function parseGlossary(html: string): CompendiumEntry[] {
  const body = html.split("<!-- FOOTER -->")[0];
  return [...body.matchAll(/<h3\b[^>]*?\sid="([^"]+)"[^>]*>([\s\S]*?)<\/h3>([\s\S]*?)(?=<h[1-3]\b|$)/g)].map(([, id, name, text]) => ({
    kind: "rule" as const, name: htmlToText(name), edition: "5.5e" as const, url: `${GLOSSARY}#${id}`, text: htmlToText(text),
  }));
}

async function rules(): Promise<CompendiumEntry[]> {
  const [data, res] = await Promise.all([ruleData(), rtRawFetch(GLOSSARY)]);
  if (!res.ok) throw new Error(`ddb-compendium: rules glossary → ${res.status}`);
  const glossary = parseGlossary(await res.text());
  if (!glossary.length) throw new Error("ddb-compendium: the rules glossary page has no entries; its layout has changed");
  // rule-data fills in what the glossary leaves out: cover, damage types, … Weapon properties always
  // stay, because a shared name means something else there ("Reach", the creature's and the weapon's).
  const known = new Set(glossary.map((g) => normalizeName(g.name)));
  const weapon = ((data.weaponProperties ?? []) as any[]).map((x) => entry("rule", x, { details: "weapon property" }));
  const extra = (["basicActions", "conditions", "rules"] as const)
    .flatMap((set) => ((data[set] ?? []) as any[]).map((x) => entry("rule", x.definition ?? x)))
    .filter((r) => !known.has(normalizeName(r.name)));
  return [...glossary, ...[...weapon, ...extra].filter((r) => r.text)];
}

const LOADERS: Record<Kind, () => Promise<CompendiumEntry[]>> = {
  feat: async () => {
    const [list, edition] = await Promise.all([gameData("feats"), editions()]);
    return list.map((f) => entry("feat", f, {
      edition: edition(f), details: ((f.prerequisites ?? []) as any[]).map((p) => htmlToText(p.description)).filter(Boolean).join("; "),
    }));
  },
  item: async () => {
    const [list, edition] = await Promise.all([gameData("items"), editions()]);
    return list.map((i) => entry("item", i, { edition: edition(i), details: itemDetails(i) }));
  },
  feature: features,
  trait: async () => {
    const [list, edition] = await Promise.all([gameData("races"), editions()]);
    return list.flatMap((r) => ((r.racialTraits ?? []) as any[]).map((t) =>
      entry("trait", { ...t.definition, isHomebrew: r.isHomebrew }, { from: r.fullName, edition: edition(r) })));
  },
  rule: rules,
};

/**
 * Every spell on any class's list. There is no "all spells" route, so it is the union over caster classes.
 * Subclass lists are not read (250 of them, ~1 MB each; 18 sampled live added nothing), so a homebrew
 * spell given only to a subclass is missed unless it is on a sheet.
 */
export function compendiumSpells(): Promise<SpellText[]> {
  return cached("spells", async () => {
    const casters = (await classes()).filter((c) => c.canCastSpells || c.spellCastingAbilityId);
    const lists = await mapLimited(casters, async (c) => {
      const query = `classId=${c.id}&classLevel=20`;
      const listed = await gameData(`spells?${query}`);
      // A class that prepares from its whole list has only its cantrips there.
      return listed.some((s) => s.definition.level > 0) ? listed : [...listed, ...await gameData(`always-known-spells?${query}`)];
    });
    const byId = new Map<number, SpellText>();
    for (const s of lists.flat()) if (!byId.has(s.definition.id)) byId.set(s.definition.id, renderSpell(s.definition));
    return [...byId.values()];
  });
}

// --- lookup ---

export interface CompendiumLookup {
  query: string;
  match: "exact" | "partial" | "none";
  results: Array<Omit<CompendiumEntry, "text"> & { text?: string }>;
  /** Names to choose from: too many partial matches, or near misses when nothing matched. */
  suggestions?: string[];
  /** Why some or all results have no text, and how to get it. */
  note?: string;
  /** Kinds that could not be searched. A miss is not conclusive while any are listed. */
  unavailable?: Array<{ kind: Kind; error: string }>;
}

/** The same wording often sits on several owners (a feature reprinted per subclass): keep one of each. */
function distinct(entries: CompendiumEntry[]): CompendiumEntry[] {
  const seen = new Map<string, CompendiumEntry>();
  for (const e of entries) {
    const key = [e.kind, e.name, e.edition, e.details, e.text].join("|");
    const first = seen.get(key);
    if (!first) seen.set(key, { ...e });
    else if (e.from && first.from && !first.from.split("; ").includes(e.from)) first.from += `; ${e.from}`;
  }
  return [...seen.values()];
}

export async function lookupCompendium(query: string, opts: { kind?: Kind; from?: string } = {}): Promise<CompendiumLookup> {
  if (!normalizeName(query)) throw new Error("beyond-mcp: that name has no letters or digits to search for");
  const kinds = opts.kind ? [opts.kind] : [...KINDS];
  const loaded = await Promise.allSettled(kinds.map((k) => cached(k, LOADERS[k])));
  const unavailable = loaded.flatMap((r, i) => r.status === "rejected" ? [{ kind: kinds[i], error: (r.reason as Error).message }] : []);
  if (unavailable.length === kinds.length) throw (loaded[0] as PromiseRejectedResult).reason;

  const from = opts.from ? normalizeName(opts.from) : "";
  const pool = loaded.flatMap((r) => r.status === "fulfilled" ? r.value : [])
    .filter((e) => !from || normalizeName(e.from ?? "").includes(from));
  const base = { query, ...(unavailable.length ? { unavailable } : {}) };

  const exact = distinct(exactMatches(pool, query));
  if (exact.length > MAX_EXACT_TEXT) {
    return {
      ...base, match: "exact", results: exact.map((e) => ({ ...e, text: undefined })),   // JSON drops it
      note: `${exact.length} entries share this name, so their text is left out. Pass kind, or from (a class, subclass or species), to pick one.`,
    };
  }
  if (exact.length) return { ...base, match: "exact", results: exact };

  const { hits, names } = partialMatches(pool, query);
  const partial = distinct(hits);
  if (names.length || partial.length > MAX_EXACT_TEXT) {
    return { ...base, match: "partial", results: [], suggestions: (names.length ? names : [...new Set(partial.map((p) => p.name))]).slice(0, 40) };
  }
  if (partial.length) return { ...base, match: "partial", results: partial };
  return { ...base, match: "none", results: [], suggestions: nearNames(pool, query) };
}
