// A stateful fake of the character-service builder routes, for tests. Ids are the ones in the
// recorded session (#17), so request bodies can be compared with the capture literally.
// What it answers is modelled on the captured response types; it is not evidence of live behaviour.

export const CHAR = 175002454;
export const CLERIC = 2190877, LIFE = 2190892, CLASS_MAP = 244477004;

const FEATURE = 12168134, TRAIT = 1960452172, BACKGROUND = 1669830167, FEAT = 1088085227;
const choice = (id: string, componentId: number, componentTypeId: number, type: number, extra: object = {}) =>
  ({ id, componentId, componentTypeId, type, parentChoiceId: null, optionValue: null, label: "Choose", isOptional: false, options: [], optionIds: [], ...extra });

const CATALOG: Record<string, any[]> = {
  classes: [
    { id: 3, name: "Cleric", sources: [{ sourceId: 1 }] },
    { id: CLERIC, name: "Cleric", sources: [{ sourceId: 145 }] },
    { id: 8, name: "Wizard", sources: [{ sourceId: 1 }] },
  ],
  subclasses: [{ id: LIFE, name: "Life Domain" }, { id: 2190893, name: "Light Domain" }],
  backgrounds: [{ id: 406478, name: "Acolyte" }],
  feats: [{ id: 1789092, name: "War Caster" }, { id: 1789101, name: "Alert" }, { id: 12, name: "Alert", isLegacy: true }],
  races: [{ entityRaceId: 1751443, entityRaceTypeId: 1743923279, fullName: "Elf" }],
  items: [
    { id: 6, entityTypeId: 701257905, name: "Chain Mail" },
    { id: 12, entityTypeId: 1782728300, name: "Mace" },
    { id: 6, entityTypeId: 1782728300, name: "Dagger" },
  ],
  spells: [
    { id: 21171496, entityTypeId: 435869154, definition: { id: 2618971, name: "Guidance" } },
  ],
  "always-known-spells": [{ id: 21171070, entityTypeId: 435869154, definition: { id: 2618900, name: "Bless" } }],
};

export interface Call { method: string; route: string; body: any }

export function fakeCharacterService() {
  const calls: Call[] = [];
  /** Routes that should fail with a 400, and routes DDB "accepts" without storing. */
  const failing = new Set<string>(), ignoring = new Set<string>();
  let sheet: any = null;
  let nextItem = 1140695297, nextInstance = 538848797;

  const blank = () => ({
    id: CHAR, name: "", race: null, background: null, classes: [], feats: [], inventory: [], characterValues: [],
    stats: [1, 2, 3, 4, 5, 6].map((id) => ({ id, value: null })), modifiers: {}, conditions: [],
    baseHitPoints: 0, bonusHitPoints: null, overrideHitPoints: null, removedHitPoints: 0, temporaryHitPoints: 0,
    activeSourceCategories: [1, 2], classSpells: [],
    choices: {
      class: [], race: [], background: [], feat: [],
      choiceDefinitions: [
        { id: `${FEATURE}-2`, options: [{ id: 6113, label: "Medicine" }, { id: 6114, label: "Religion" }, { id: 9999, label: "Not offered here" }] },
        { id: `${FEATURE}-3`, options: [{ id: 4496843, label: "Protector" }, { id: 4496844, label: "Thaumaturge" }] },
        { id: `${TRAIT}-2`, options: [{ id: 5736, label: "Medium" }] },
        { id: `${BACKGROUND}-2`, options: [{ id: 3784, label: "Wisdom" }, { id: 3799, label: "Wisdom" }] },
        { id: `${FEAT}-2`, options: [{ id: 7001, label: "Constitution Score" }] },
      ],
    },
  });

  const answer = (group: string, b: any) => {
    const c = sheet.choices[group].find((x: any) => x.id === b.choiceKey && x.type === b.type);
    if (!c) return false;
    c.optionValue = Number(b.choiceValue);
    if (c.type === 3) c.id = `${c.id.split("-").slice(0, 2).join("-")}-${nextInstance++}`;   // live: an answered option choice is renamed
    if (c.type === 7) { sheet.classes[0].subclassDefinition = CATALOG.subclasses.find((s) => s.id === c.optionValue); }
    if (c.type === 6) {
      sheet.feats.push({ definition: CATALOG.feats.find((f) => f.id === c.optionValue) });
      sheet.choices.feat.push(choice("feat-asi", c.optionValue, FEAT, 2));
    }
    return true;
  };

  const routes: Record<string, (b: any) => unknown> = {
    "POST builder/standard-build": () => { sheet = blank(); return { characterId: CHAR }; },
    "PUT description/name": (b) => { sheet.name = b.name; },
    "PUT character/source-categories": (b) => { sheet.activeSourceCategories = b.activeSourceCategories; },
    "DELETE character": () => { sheet = null; },
    "POST class": (b) => {
      const def = CATALOG.classes.find((c) => c.id === b.classId);
      const feature = (id: number, name: string) => ({ definition: { id, name } });
      sheet.classes.push({ id: CLASS_MAP, level: b.level, definition: def, subclassDefinition: null,
        classFeatures: [feature(10292195, "Core Cleric Traits"), feature(10292197, "Divine Order"), feature(10292199, "Cleric Subclass"), feature(10292200, "Ability Score Improvement")] });
      // Live: a setting-book system arrives as a feat with an unanswered, unmarked choice.
      sheet.feats.push({ definition: { id: 2048517, name: "Dark Bargain", categories: [{ tagName: "__DISGUISE_FEAT" }] } });
      sheet.choices.feat.push(choice("3-316418", 2048517, FEAT, 3));
      sheet.classSpells.push({ characterClassId: CLASS_MAP, spells: [] });
      sheet.choices.class.push(choice("skill", 10292195, FEATURE, 2, { optionIds: [6113, 6114] }), choice("3-1675300", 10292197, FEATURE, 3));
    },
    "PUT class/level": (b) => {
      sheet.classes[0].level = b.level;
      if (b.level >= 3) sheet.choices.class.push(choice("subclass", 10292199, FEATURE, 7));
      if (b.level >= 4) sheet.choices.class.push(choice("asi", 10292200, FEATURE, 6));
    },
    "DELETE class": (b) => { sheet.classes = sheet.classes.filter((c: any) => c.id !== b.characterClassId); sheet.choices.class = []; },
    "PUT class/feature/choice": (b) => answer("class", b),
    "PUT feat/choice": (b) => answer("feat", b),
    "PUT race/trait/choice": (b) => answer("race", b),
    "PUT background/choice": (b) => answer("background", b),
    "PUT race": (b) => {
      sheet.race = { ...CATALOG.races.find((r) => r.entityRaceId === b.entityRaceId), racialTraits: [{ definition: { id: 13856162, name: "Size" } }, { definition: { id: 13856166, name: "Ability Score Increases", categories: [{ tagName: "__INITIAL_ASI" }] } }] };
      sheet.choices.race = [choice("species-asi", 13856166, TRAIT, 3), choice("size", 13856162, TRAIT, 2), choice("extra", 13856162, TRAIT, 2, { isOptional: true })];
    },
    "PUT background": (b) => {
      sheet.background = { definition: CATALOG.backgrounds.find((x) => x.id === b.backgroundId) };
      sheet.feats.push({ definition: { id: 1789139, name: "Ability Score Improvements", categories: [{ tagName: "__INITIAL_ASI" }] } });
      sheet.choices.background = [choice("bg", b.backgroundId, BACKGROUND, 2)];
    },
    "PUT character/ability-score/type": () => { for (const s of sheet.stats) s.value = null; },
    "PUT character/ability-score": (b) => { sheet.stats.find((s: any) => s.id === b.statId).value = b.value; },
    "POST spell": (b) => { sheet.classSpells[0].spells.push({ definition: { id: b.spellId }, prepared: false }); },
    "PUT spell/prepared": (b) => { sheet.classSpells[0].spells.push({ definition: { id: b.spellId }, prepared: b.prepared }); },
    "POST inventory/item": (b) => {
      const addItems = b.equipment.map((e: any) => ({ id: nextItem++, entityTypeId: 1439493548, quantity: e.quantity, equipped: false,
        definition: CATALOG.items.find((i) => i.id === e.entityId && i.entityTypeId === e.entityTypeId) }));
      sheet.inventory.push(...addItems);
      return { addItems };
    },
    "PUT inventory/item/equipped": (b) => { sheet.inventory.find((i: any) => i.id === b.id).equipped = b.value; },
    "DELETE inventory/item": (b) => { sheet.inventory = sheet.inventory.filter((i: any) => i.id !== b.id); },
    "PUT custom/value": (b) => { sheet.characterValues.push({ typeId: b.typeId, value: b.value, valueId: b.valueId, valueTypeId: b.valueTypeId }); },
  };

  const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => structuredClone(body), text: async () => JSON.stringify(body) });

  async function rtRawFetch(url: string, opts: { method?: string; body?: string } = {}) {
    if (url.includes("character-service-scds")) {
      return reply(200, { foundCharacters: sheet ? [{ characterId: CHAR, name: sheet.name, level: sheet.classes[0]?.level, armorClass: 16, hitPointInfo: { current: maxHp(), maximum: maxHp(), temp: 0 } }] : [] });
    }
    const route = url.split("/character/v5/")[1];
    const data = route.match(/^game-data\/([a-z-]+)\?/)?.[1];
    if (data) return reply(200, { success: true, data: CATALOG[data] });
    const method = opts.method ?? "GET", body = JSON.parse(opts.body ?? "{}"), key = `${method} ${route}`;
    calls.push({ method, route, body });
    if (failing.has(key) || !routes[key]) return reply(400, { success: false, message: "The parameters provided are invalid.", data: [key] });
    const result = ignoring.has(key) ? undefined : routes[key](body);
    if (result === false) return reply(400, { success: false, message: "unknown choice", data: null });
    return reply(200, { success: true, message: "ok", data: result ?? "" });
  }

  const maxHp = () => sheet.baseHitPoints + Math.floor((sheet.stats[2].value - 10) / 2) * (sheet.classes[0]?.level ?? 0);

  async function rtGetRawCharacter() {
    if (!sheet) throw new Error("ddb-rt character → 404");
    return structuredClone(sheet);
  }

  return { calls, failing, ignoring, rtRawFetch, rtGetRawCharacter, bodies: (key: string) => calls.filter((c) => `${c.method} ${c.route}` === key).map((c) => c.body) };
}
