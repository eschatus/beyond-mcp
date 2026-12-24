// The character builder's mutations: take a character from nothing to playable (#17).
//
// Routes and body fields come from a recorded builder session (docs/ddb-builder-protocol.md). As in
// ddb-write.ts there is no policy here: each function makes one change to the character id it is given.
// Names resolve through game-data/* and an ambiguous one throws with the ids; every write is read back
// from the sheet, and a difference throws.

import { rtRawFetch, rtGetRawCharacter } from "./ddb-rt.js";
import { DdbWriteError, mutate } from "./ddb-write.js";
import { settle } from "./ddb-homebrew-core.js";
import { decodeEntities } from "./html.js";

const GAME_DATA = "https://character-service.dndbeyond.com/character/v5/game-data";

// Constants seen in the capture.
const CHARACTER_ENTITY_TYPE = 1581111423; // an item's container when it is carried, not in a bag
const MANUAL_SCORES = 2;                  // abilityScoreType; 1 is the standard array
const BASE_SCORE = 1;                     // ability-score `type`
const CUSTOM_NAME = 8;                    // custom/value typeId
const CHOICE_FEAT = 6;                    // choice types whose options are a catalogue, not on the sheet
const CHOICE_SUBCLASS = 7;
const INITIAL_ASI = "__INITIAL_ASI";      // tags the feature that grants a character's starting ability increases

const READ_BACK_DELAYS_MS = [500, 1500, 4000];
let delays: readonly number[] = READ_BACK_DELAYS_MS;
/** Tests only: read back without waiting. */
export function setReadBackDelays(ms: readonly number[]): void { delays = ms; }

/** A name, or { value: id } where a name repeats (the same convention as the homebrew tools). */
export type Ref = string | { value: string };

// --- names → ids ---

interface Entry { key: string; name: string; raw: any }

const norm = (s: string) => decodeEntities(s).trim().toLowerCase();

function hint(e: Entry): string {
  const def = e.raw.definition ?? e.raw;
  const sources = ((def.sources ?? []) as any[]).map((s) => s.sourceId).filter((x) => x != null);
  const notes = [def.isLegacy && "legacy", def.isHomebrew && "homebrew", sources.length && `source ${sources.join("/")}`].filter(Boolean);
  return `${e.name} = {value: "${e.key}"}${notes.length ? ` (${notes.join(", ")})` : ""}`;
}

/** Exactly one entry, or a throw that says what the caller can pass instead. Never a guess. */
export function resolveRef(entries: Entry[], ref: Ref, what: string): Entry {
  const hits = typeof ref === "string"
    ? entries.filter((e) => norm(e.name) === norm(ref))
    : entries.filter((e) => e.key === ref.value);
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) {
    throw new Error(`ddb-builder: ${what} ${JSON.stringify(ref)} is ambiguous. Pass one of: ${hits.map(hint).join("; ")}`);
  }
  const near = typeof ref === "string" ? entries.filter((e) => norm(e.name).includes(norm(ref))) : [];
  const shown = (near.length ? near : entries).slice(0, 30);
  throw new Error(
    `ddb-builder: no ${what} matches ${JSON.stringify(ref)}. ${near.length ? "Close" : "Available"} (${shown.length} of ${near.length || entries.length}): ` +
    (shown.map(hint).join("; ") || "none"),
  );
}

async function gameData(path: string): Promise<any[]> {
  const res = await rtRawFetch(`${GAME_DATA}/${path}`);
  if (!res.ok) throw new Error(`ddb-builder: game-data/${path} → ${res.status}`);
  const body = await res.json() as { data?: unknown };
  if (!Array.isArray(body.data)) throw new Error(`ddb-builder: game-data/${path} answered without a data list`);
  return body.data;
}

const byId = (raw: any): Entry => ({ key: String(raw.id), name: raw.name ?? "", raw });

const catalog = {
  classes: async () => (await gameData("classes?sharingSetting=2")).map(byId),
  subclasses: async (baseClassId: number) => (await gameData(`subclasses?sharingSetting=2&baseClassId=${baseClassId}`)).map(byId),
  backgrounds: async () => (await gameData("backgrounds?sharingSetting=2")).map(byId),
  feats: async () => (await gameData("feats?sharingSetting=2")).map(byId),
  // Species and items need both ids: item ids repeat between armor, weapons and gear.
  species: async () => (await gameData("races?sharingSetting=2")).map((raw): Entry => ({ key: `${raw.entityRaceTypeId}:${raw.entityRaceId}`, name: raw.fullName ?? "", raw })),
  items: async () => (await gameData("items?sharingSetting=2")).map((raw): Entry => ({ key: `${raw.entityTypeId}:${raw.id}`, name: raw.name ?? "", raw })),
  // For a class that prepares from its whole list (cleric, druid), `spells` holds only the cantrips and
  // the levelled spells are in `always-known-spells`. Other classes repeat spells across the two.
  spells: async (classId: number, classLevel: number) => {
    const query = `sharingSetting=2&classId=${classId}&classLevel=${classLevel}`;
    const [listed, known] = await Promise.all([gameData(`spells?${query}`), gameData(`always-known-spells?${query}`)]);
    const byDefinition = new Map<string, Entry>();
    for (const raw of [...known, ...listed]) byDefinition.set(String(raw.definition?.id), { key: String(raw.definition?.id), name: raw.definition?.name ?? "", raw });
    return [...byDefinition.values()];
  },
};

// --- read-back ---

async function readBack(characterId: number, what: string, check: (sheet: any) => string[]): Promise<any> {
  const { value, mismatches } = await settle(async () => {
    const sheet = await rtGetRawCharacter(characterId);
    return { value: sheet, mismatches: check(sheet) };
  }, delays);
  if (mismatches.length) {
    throw new DdbWriteError(`ddb-builder: character ${characterId}: D&D Beyond accepted ${what}, but the sheet reads back differently: ${mismatches.join("; ")}`, 200, mismatches);
  }
  return value;
}

/** Run a later step of a multi-step change; if it fails, say what already happened. */
async function after<T>(done: string, step: () => Promise<T>): Promise<T> {
  try { return await step(); }
  catch (e) { throw new Error(`${done} A later step failed: ${(e as Error).message}`, { cause: e }); }
}

const expectEq = (label: string, want: unknown, got: unknown): string[] =>
  want === got ? [] : [`${label}: asked ${JSON.stringify(want)}, sheet has ${JSON.stringify(got ?? null)}`];

// --- the sheet, as the builder tools report it ---

const STATS = ["strength", "dexterity", "constitution", "intelligence", "wisdom", "charisma"] as const;
export type AbilityScores = Record<(typeof STATS)[number], number>;

export function summarizeSheet(sheet: any) {
  const base = Object.fromEntries(STATS.map((name, i) => [name, ((sheet.stats ?? []) as any[]).find((s) => s.id === i + 1)?.value ?? null]));
  const missing = [
    !sheet.race && "species",
    !sheet.classes?.length && "class",
    !sheet.background?.definition && !sheet.background?.hasCustomBackground && "background",
    Object.values(base).some((v) => v === null) && "ability scores",
  ].filter((x): x is string => Boolean(x));
  return {
    id: sheet.id as number,
    name: sheet.name as string,
    species: (sheet.race?.fullName ?? null) as string | null,
    background: (sheet.background?.definition?.name ?? null) as string | null,
    classes: ((sheet.classes ?? []) as any[]).map((c) => ({ name: c.definition?.name, level: c.level, subclass: c.subclassDefinition?.name ?? null })),
    baseAbilityScores: base,
    missing,
    pendingChoices: sheetChoices(sheet).filter((c) => c.raw.optionValue == null && !c.optional).length,
  };
}

// --- create / delete ---

export async function createCharacter(name: string, sourceCategoryIds?: number[]) {
  const { data } = await mutate<any>("builder/standard-build", "POST", { showHelpText: false });
  const id = typeof data === "number" ? data : data?.characterId;
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error(`ddb-builder: D&D Beyond created a character but its reply had no id (${JSON.stringify(data)?.slice(0, 200)}). Look for a new unnamed character in My Characters.`);
  }
  return after(`Character ${id} was created. Do not create it again: continue with this id, or remove it on D&D Beyond.`, async () => {
    await mutate("description/name", "PUT", { characterId: id, name });
    if (sourceCategoryIds) await mutate("character/source-categories", "PUT", { characterId: id, activeSourceCategories: sourceCategoryIds });
    const sheet = await readBack(id, "the new character", (s) => [
      ...expectEq("name", name, s.name),
      ...(sourceCategoryIds && Array.isArray(s.activeSourceCategories)
        ? expectEq("source categories", [...sourceCategoryIds].sort().join(), [...s.activeSourceCategories].sort().join()) : []),
    ]);
    return {
      ...summarizeSheet(sheet),
      ...(sourceCategoryIds ? { sourceCategoryIds: sheet.activeSourceCategories ?? "accepted, but the sheet does not show them, so not confirmed" } : {}),
    };
  });
}

/** Deleting is final, so the caller must also give the name the sheet has now. */
export async function deleteCharacter(characterId: number, name: string) {
  const sheet = await rtGetRawCharacter(characterId);
  if (sheet.name !== name) throw new Error(`ddb-builder: character ${characterId} is named ${JSON.stringify(sheet.name)}, not ${JSON.stringify(name)}. Nothing was deleted.`);
  await mutate("character", "DELETE", { characterId });
  return { id: characterId, name, deleted: true };
}

// --- species, background, class, abilities ---

export async function setSpecies(characterId: number, species: Ref) {
  const { raw } = resolveRef(await catalog.species(), species, "species");
  await mutate("race", "PUT", { characterId, entityRaceId: raw.entityRaceId, entityRaceTypeId: raw.entityRaceTypeId });
  return summarizeSheet(await readBack(characterId, "the species", (s) => [
    ...expectEq("species id", raw.entityRaceId, s.race?.entityRaceId),
    ...expectEq("species type", raw.entityRaceTypeId, s.race?.entityRaceTypeId),
  ]));
}

export async function setBackground(characterId: number, background: Ref) {
  const { raw } = resolveRef(await catalog.backgrounds(), background, "background");
  await mutate("background", "PUT", { characterId, backgroundId: raw.id });
  return summarizeSheet(await readBack(characterId, "the background", (s) => expectEq("background id", raw.id, s.background?.definition?.id)));
}

const classOn = (sheet: any, classId: number) => ((sheet.classes ?? []) as any[]).find((c) => c.definition?.id === classId);

/** One of the character's own classes. `ref` may be omitted when it has exactly one. */
function ownClass(sheet: any, ref?: Ref): any {
  const entries = ((sheet.classes ?? []) as any[]).map((c): Entry => ({ key: String(c.definition?.id), name: c.definition?.name ?? "", raw: c }));
  if (ref === undefined) {
    if (entries.length === 1) return entries[0].raw;
    throw new Error(`ddb-builder: the character has ${entries.length} classes; say which one.`);
  }
  return resolveRef(entries, ref, "class on this character").raw;
}

export async function setClass(characterId: number, cls: Ref, level: number, subclass?: Ref) {
  const { raw: def, name } = resolveRef(await catalog.classes(), cls, "class");
  // Resolve the subclass before writing anything, so a bad name changes nothing.
  const sub = subclass === undefined ? undefined : resolveRef(await catalog.subclasses(def.id), subclass, `${name} subclass`);

  let sheet = await rtGetRawCharacter(characterId);
  // The builder adds a class at level 1 and then raises it.
  if (!classOn(sheet, def.id)) {
    await mutate("class", "POST", { characterId, classId: def.id, level: 1 });
    sheet = await readBack(characterId, "the class", (s) => classOn(s, def.id) ? [] : [`${name} is not on the sheet`]);
  }
  const own = classOn(sheet, def.id);
  return after(`Character ${characterId} has ${name} at level ${own.level}; calling ddb_set_character_class again is safe.`, async () => {
    if (own.level !== level) {
      await mutate("class/level", "PUT", { characterId, classId: def.id, classMappingId: own.id, level });
      sheet = await readBack(characterId, "the level", (s) => expectEq(`${name} level`, level, classOn(s, def.id)?.level));
    }
    if (sub && classOn(sheet, def.id).subclassDefinition?.id !== sub.raw.id) {
      const choice = sheetChoices(sheet).find((c) => c.group === "class" && c.raw.type === CHOICE_SUBCLASS && c.owner?.id === own.id);
      if (!choice) throw new Error(`ddb-builder: ${name} has no subclass choice at level ${level}.`);
      await putChoice(characterId, choice, sub.raw.id);
      sheet = await readBack(characterId, "the subclass", (s) => expectEq("subclass id", sub.raw.id, classOn(s, def.id)?.subclassDefinition?.id));
    }
    return summarizeSheet(sheet);
  });
}

export async function removeClass(characterId: number, cls: Ref) {
  const own = ownClass(await rtGetRawCharacter(characterId), cls);
  await mutate("class", "DELETE", { characterId, characterClassId: own.id, newCharacterXp: null });
  return summarizeSheet(await readBack(characterId, "removing the class", (s) =>
    ((s.classes ?? []) as any[]).some((c) => c.id === own.id) ? [`${own.definition?.name} is still on the sheet`] : []));
}

/** Switching to manual scores blanks all six, and one blank makes the sheet unusable, so all six are always written. */
export async function setAbilityScores(characterId: number, scores: AbilityScores) {
  await mutate("character/ability-score/type", "PUT", { characterId, abilityScoreType: MANUAL_SCORES });
  return after(`Character ${characterId} is now on manual ability scores and some may be blank; call ddb_set_ability_scores again.`, async () => {
    for (const [i, stat] of STATS.entries()) {
      await mutate("character/ability-score", "PUT", { characterId, statId: i + 1, type: BASE_SCORE, value: scores[stat] });
    }
    return summarizeSheet(await readBack(characterId, "the ability scores", (s) =>
      STATS.flatMap((stat, i) => expectEq(stat, scores[stat], ((s.stats ?? []) as any[]).find((x) => x.id === i + 1)?.value))));
  });
}

// --- choices ---

const GROUPS = ["class", "race", "background", "feat"] as const;
interface SheetChoice { group: (typeof GROUPS)[number]; raw: any; from: string; optional: boolean; owner?: any }

/**
 * Setting-book systems (Dark Bargain, Faction Renown, …) that D&D Beyond attaches as feats to every
 * character with a class. Nobody has to answer their choices, though the sheet does not mark them optional.
 */
const isDisguiseFeat = (feat: any): boolean => hasTag(feat, "__DISGUISE_FEAT");
const hasTag = (x: any, tag: string): boolean => ((x?.definition?.categories ?? []) as any[]).some((c) => c.tagName === tag);

/** Every choice on the sheet that the captured routes can answer, with where it comes from. */
function sheetChoices(sheet: any): SheetChoice[] {
  const classes = (sheet.classes ?? []) as any[];
  // A 2024 species carries ability increases for use with an older background. When the background
  // brings its own (as a feat), D&D Beyond ignores the species' ones, so nobody has to answer them.
  const backgroundIncreases = ((sheet.feats ?? []) as any[]).some((f) => hasTag(f, INITIAL_ASI));
  return GROUPS.flatMap((group) => ((sheet.choices?.[group] ?? []) as any[]).map((raw): SheetChoice => {
    if (group === "class") {
      const feature = (c: any) => ((c.classFeatures ?? []) as any[]).find((f) => f.definition?.id === raw.componentId);
      const owner = classes.find(feature);
      return { group, raw, owner, optional: Boolean(raw.isOptional), from: owner ? `${owner.definition?.name}: ${feature(owner).definition.name}` : `class feature ${raw.componentId}` };
    }
    const feat = group === "feat" ? ((sheet.feats ?? []) as any[]).find((f) => f.definition?.id === raw.componentId) : undefined;
    const trait = group === "race" ? ((sheet.race?.racialTraits ?? []) as any[]).find((t) => t.definition?.id === raw.componentId) : undefined;
    const named = group === "race" ? trait?.definition?.name
      : group === "feat" ? feat?.definition?.name
      : sheet.background?.definition?.name;
    return { group, raw, optional: Boolean(raw.isOptional) || isDisguiseFeat(feat) || (backgroundIncreases && hasTag(trait, INITIAL_ASI)), from: named ?? `${group} ${raw.componentId}` };
  }));
}

/** A choice's options: on the sheet, or for feats and subclasses the matching catalogue. */
async function choiceOptions(sheet: any, choice: SheetChoice): Promise<Entry[]> {
  const { raw } = choice;
  const allowed = new Set(((raw.optionIds ?? []) as unknown[]).map(String));
  const permit = (es: Entry[]) => allowed.size ? es.filter((e) => allowed.has(e.key)) : es;
  const defs = ((sheet.choices?.choiceDefinitions ?? []) as any[]).find((d) => d.id === `${raw.componentTypeId}-${raw.type}`)?.options as any[] | undefined;
  const local = raw.options?.length ? raw.options as any[] : defs;
  if (local?.length) return permit(local.map((o) => ({ key: String(o.id), name: o.label ?? "", raw: o })));
  if (raw.type === CHOICE_FEAT) return permit(await catalog.feats());
  if (raw.type === CHOICE_SUBCLASS && choice.owner) return permit(await catalog.subclasses(choice.owner.definition.id));
  return [];
}

export async function listChoices(characterId: number, includeAnswered = false) {
  const sheet = await rtGetRawCharacter(characterId);
  const choices = [];
  for (const c of sheetChoices(sheet)) {
    if (!includeAnswered && c.raw.optionValue != null) continue;
    const options = await choiceOptions(sheet, c);
    const count = new Map<string, number>();
    for (const o of options) count.set(norm(o.name), (count.get(norm(o.name)) ?? 0) + 1);
    const chosen = options.find((o) => o.key === String(c.raw.optionValue));
    choices.push({
      choiceId: c.raw.id as string,
      from: c.from,
      label: (c.raw.label ?? null) as string | null,
      optional: c.optional,
      ...(c.raw.optionValue != null ? { answer: chosen?.name ?? c.raw.optionValue } : {}),
      // The feat catalogue is long and the same for every feat choice, so it is not repeated here.
      options: c.raw.type === CHOICE_FEAT ? `any of ${options.length} feats, by name`
        : options.map((o) => count.get(norm(o.name))! > 1 ? { label: o.name, value: o.key } : o.name),
    });
  }
  return { ...summarizeSheet(sheet), choices };
}

// The capture shows one route per group, and `choiceValue` as a string for feats and a number for the rest.
async function putChoice(characterId: number, choice: SheetChoice, value: number): Promise<void> {
  const { raw, group, owner } = choice;
  const common = { characterId, type: raw.type, choiceKey: raw.id };
  if (group === "race") await mutate("race/trait/choice", "PUT", { ...common, racialTraitId: raw.componentId, choiceValue: value });
  else if (group === "background") await mutate("background/choice", "PUT", { ...common, choiceValue: value });
  else if (group === "feat") await mutate("feat/choice", "PUT", { ...common, id: raw.componentId, choiceValue: String(value) });
  else {
    if (!owner) throw new Error(`ddb-builder: choice ${raw.id} belongs to no class on the sheet`);
    await mutate("class/feature/choice", "PUT", {
      ...common,
      // Once a subclass is set the builder sends the subclass's id here, even for a base-class feature.
      // The subclass choice itself went out with the base class's id.
      classId: raw.type === CHOICE_SUBCLASS ? owner.definition.id : owner.subclassDefinition?.id ?? owner.definition.id,
      classMappingId: owner.id,
      classFeatureId: raw.componentId,
      choiceValue: value,
      parentChoiceId: raw.parentChoiceId ?? null,
    });
  }
}

/**
 * What stays the same about a choice when it is answered. Its id does not: answering "3-1675300" turns
 * it into "3-1675300-538848797" (live-observed), so only the first two segments identify it. Those
 * repeat between components ("3-0" on several feats), hence the group and component.
 */
const choiceIdentity = (c: SheetChoice) =>
  [c.group, c.raw.componentTypeId, c.raw.componentId, c.raw.type, String(c.raw.id).split("-").slice(0, 2).join("-")].join("|");

export async function answerChoice(characterId: number, choiceId: string, option: Ref) {
  const sheet = await rtGetRawCharacter(characterId);
  const choice = sheetChoices(sheet).find((c) => c.raw.id === choiceId);
  if (!choice) throw new Error(`ddb-builder: character ${characterId} has no choice ${JSON.stringify(choiceId)}. Ids change as the build does; call ddb_list_character_choices again.`);
  const picked = resolveRef(await choiceOptions(sheet, choice), option, `option for "${choice.from}"`);
  const value = Number(picked.key);
  if (!Number.isInteger(value)) throw new Error(`ddb-builder: option ${JSON.stringify(picked.key)} has no numeric id`);
  await putChoice(characterId, choice, value);
  const now = await readBack(characterId, "the choice", (s) => {
    const stored = sheetChoices(s).find((c) => choiceIdentity(c) === choiceIdentity(choice));
    return stored ? expectEq(`choice "${choice.from}"`, picked.key, stored.raw.optionValue == null ? null : String(stored.raw.optionValue)) : [`choice ${choiceId} is no longer on the sheet`];
  });
  return { ...summarizeSheet(now), answered: { from: choice.from, option: picked.name } };
}

// --- spells ---

export async function setSpell(characterId: number, spell: Ref, action: "add" | "prepare" | "unprepare", cls?: Ref) {
  const own = ownClass(await rtGetRawCharacter(characterId), cls);
  const { raw, name } = resolveRef(await catalog.spells(own.definition.id, own.level), spell, `${own.definition.name} spell`);
  // `id` and `entityTypeId` are the catalogue entry's (the class's listing of the spell), not the spell definition's.
  const body = { characterId, characterClassId: own.id, spellId: raw.definition.id, id: raw.id, entityTypeId: raw.entityTypeId };
  if (action === "add") await mutate("spell", "POST", body);
  else await mutate("spell/prepared", "PUT", { ...body, prepared: action === "prepare" });
  await readBack(characterId, `${action} ${name}`, (s) => {
    const list = ((s.classSpells ?? []) as any[]).find((c) => c.characterClassId === own.id)?.spells as any[] | undefined;
    const stored = list?.find((x) => x.definition?.id === raw.definition.id);
    if (action === "add") return stored ? [] : [`${name} is not on the ${own.definition.name} list`];
    return expectEq(`${name} prepared`, action === "prepare", Boolean(stored?.prepared));
  });
  return { id: characterId, class: own.definition.name as string, spell: name, action };
}

// --- inventory ---

const itemOn = (sheet: any, itemId: number) => ((sheet.inventory ?? []) as any[]).find((i) => i.id === itemId);
const customName = (sheet: any, item: any): string | null =>
  ((sheet.characterValues ?? []) as any[]).find((v) => v.typeId === CUSTOM_NAME && String(v.valueId) === String(item.id) && String(v.valueTypeId) === String(item.entityTypeId))?.value ?? null;
const describeItem = (sheet: any, item: any) => ({
  itemId: item.id as number, item: item.definition?.name as string, name: customName(sheet, item) ?? item.definition?.name as string,
  quantity: item.quantity as number, equipped: Boolean(item.equipped),
});

export function listInventory(sheet: any) {
  return ((sheet.inventory ?? []) as any[]).map((i) => describeItem(sheet, i));
}

export interface ItemChanges { equipped?: boolean; name?: string }

export async function updateItem(characterId: number, itemId: number, changes: ItemChanges) {
  const item = itemOn(await rtGetRawCharacter(characterId), itemId);
  if (!item) throw new Error(`ddb-builder: character ${characterId} has no inventory item ${itemId}`);
  if (changes.equipped !== undefined) await mutate("inventory/item/equipped", "PUT", { characterId, id: itemId, value: changes.equipped });
  if (changes.name !== undefined) {
    await mutate("custom/value", "PUT", {
      characterId, typeId: CUSTOM_NAME, value: changes.name, notes: null,
      valueId: String(itemId), valueTypeId: String(item.entityTypeId), contextId: null, contextTypeId: null, partyId: null,
    });
  }
  const sheet = await readBack(characterId, "the item change", (s) => {
    const now = itemOn(s, itemId);
    if (!now) return [`item ${itemId} is gone`];
    return [
      ...(changes.equipped === undefined ? [] : expectEq("equipped", changes.equipped, Boolean(now.equipped))),
      ...(changes.name === undefined ? [] : expectEq("name", changes.name, customName(s, now))),
    ];
  });
  return describeItem(sheet, itemOn(sheet, itemId));
}

export async function addItem(characterId: number, item: Ref, quantity: number, changes: ItemChanges = {}) {
  const { raw, name } = resolveRef(await catalog.items(), item, "item");
  const { data } = await mutate<any>("inventory/item", "POST", {
    characterId,
    equipment: [{ containerEntityId: characterId, containerEntityTypeId: CHARACTER_ENTITY_TYPE, entityId: raw.id, entityTypeId: raw.entityTypeId, quantity }],
  });
  const ids = ((data?.addItems ?? []) as any[]).map((i) => i.id as number);
  if (!ids.length) throw new Error(`ddb-builder: D&D Beyond accepted ${name} but its reply lists no added item. Check the inventory before adding it again.`);
  return after(`${name} was added as item ${ids.join(", ")}. Do not add it again; use ddb_update_character_item.`, async () => {
    const sheet = await readBack(characterId, "the item", (s) => ids.filter((id) => !itemOn(s, id)).map((id) => `item ${id} is not in the inventory`));
    if (changes.equipped === undefined && changes.name === undefined) return ids.map((id) => describeItem(sheet, itemOn(sheet, id)));
    const out = [];
    for (const id of ids) out.push(await updateItem(characterId, id, changes));
    return out;
  });
}

export async function removeItem(characterId: number, itemId: number) {
  const item = itemOn(await rtGetRawCharacter(characterId), itemId);
  if (!item) throw new Error(`ddb-builder: character ${characterId} has no inventory item ${itemId}`);
  await mutate("inventory/item", "DELETE", { characterId, id: itemId, removeContainerContents: false });
  await readBack(characterId, "removing the item", (s) => itemOn(s, itemId) ? [`item ${itemId} is still in the inventory`] : []);
  return { itemId, item: item.definition?.name as string, removed: true };
}
