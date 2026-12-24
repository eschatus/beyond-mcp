import { describe, it, expect, vi, beforeEach } from "vitest";

const rt = vi.hoisted(() => ({ rtRawFetch: vi.fn(), rtGetRawCharacter: vi.fn() }));
vi.mock("./ddb-rt.js", async (original) => ({ ...await original<object>(), ...rt }));

import * as b from "./ddb-builder.js";
import { fakeCharacterService, CHAR, CLERIC, LIFE, CLASS_MAP } from "./ddb-builder.fixtures.js";

let ddb: ReturnType<typeof fakeCharacterService>;
beforeEach(() => {
  ddb = fakeCharacterService();
  rt.rtRawFetch.mockImplementation(ddb.rtRawFetch);
  rt.rtGetRawCharacter.mockImplementation(ddb.rtGetRawCharacter);
  b.setReadBackDelays([]);
});

const cleric = { value: String(CLERIC) };
const SCORES = { strength: 14, dexterity: 12, constitution: 13, intelligence: 8, wisdom: 15, charisma: 10 };

// Bodies below are copied from the recorded session (#17); the redacted strings are the only inference.
describe("request bodies match the capture", () => {
  beforeEach(async () => { await b.createCharacter("zz test"); });

  it("name and source categories", async () => {
    await b.createCharacter("zz two", [1, 2, 10]);
    expect(ddb.bodies("PUT description/name").at(-1)).toEqual({ characterId: CHAR, name: "zz two" });
    expect(ddb.bodies("PUT character/source-categories")).toEqual([{ characterId: CHAR, activeSourceCategories: [1, 2, 10] }]);
  });

  it("class: added at 1, raised, subclass by its choice; removed", async () => {
    const sheet = await b.setClass(CHAR, cleric, 5, "life domain");
    expect(sheet.classes).toEqual([{ name: "Cleric", level: 5, subclass: "Life Domain" }]);
    expect(ddb.bodies("POST class")).toEqual([{ characterId: CHAR, classId: CLERIC, level: 1 }]);
    expect(ddb.bodies("PUT class/level")).toEqual([{ characterId: CHAR, classId: CLERIC, classMappingId: CLASS_MAP, level: 5 }]);
    expect(ddb.bodies("PUT class/feature/choice")).toEqual([
      { characterId: CHAR, classId: CLERIC, classMappingId: CLASS_MAP, classFeatureId: 10292199, type: 7, choiceKey: "subclass", choiceValue: LIFE, parentChoiceId: null }]);
    await b.removeClass(CHAR, "Cleric");
    expect(ddb.bodies("DELETE class")).toEqual([{ characterId: CHAR, characterClassId: CLASS_MAP, newCharacterXp: null }]);
  });

  it("choices: numbers for class, species and background, a string for feats", async () => {
    await b.setClass(CHAR, cleric, 5);
    await b.answerChoice(CHAR, "skill", "Medicine");
    await b.answerChoice(CHAR, "subclass", "Life Domain");
    await b.answerChoice(CHAR, "asi", "War Caster");
    await b.answerChoice(CHAR, "feat-asi", "Constitution Score");
    expect(ddb.bodies("PUT class/feature/choice")).toMatchObject([
      { classId: CLERIC, classFeatureId: 10292195, type: 2, choiceValue: 6113 },
      { classId: CLERIC, classFeatureId: 10292199, type: 7, choiceValue: LIFE },
      { classId: LIFE, classFeatureId: 10292200, type: 6, choiceValue: 1789092 }, // the subclass's id, as recorded
    ]);
    expect(ddb.bodies("PUT feat/choice")).toEqual([{ characterId: CHAR, id: 1789092, type: 2, choiceKey: "feat-asi", choiceValue: "7001" }]);

    await b.setSpecies(CHAR, "elf");
    await b.answerChoice(CHAR, "size", "Medium");
    expect(ddb.bodies("PUT race")).toEqual([{ characterId: CHAR, entityRaceId: 1751443, entityRaceTypeId: 1743923279 }]);
    expect(ddb.bodies("PUT race/trait/choice")).toEqual([{ characterId: CHAR, racialTraitId: 13856162, type: 2, choiceKey: "size", choiceValue: 5736 }]);

    await b.setBackground(CHAR, "Acolyte");
    await b.answerChoice(CHAR, "bg", { value: "3784" });
    expect(ddb.bodies("PUT background")).toEqual([{ characterId: CHAR, backgroundId: 406478 }]);
    expect(ddb.bodies("PUT background/choice")).toEqual([{ characterId: CHAR, type: 2, choiceKey: "bg", choiceValue: 3784 }]);
  });

  it("ability scores: manual, then all six", async () => {
    const sheet = await b.setAbilityScores(CHAR, SCORES);
    expect(sheet.baseAbilityScores).toEqual(SCORES);
    expect(ddb.bodies("PUT character/ability-score/type")).toEqual([{ characterId: CHAR, abilityScoreType: 2 }]);
    expect(ddb.bodies("PUT character/ability-score")).toEqual([14, 12, 13, 8, 15, 10].map((value, i) => ({ characterId: CHAR, statId: i + 1, type: 1, value })));
  });

  it("spells use the class listing's id, not the definition's", async () => {
    await b.setClass(CHAR, cleric, 1);
    await b.setSpell(CHAR, "Guidance", "add");
    await b.setSpell(CHAR, "Bless", "prepare");
    expect(ddb.bodies("POST spell")).toEqual([{ characterId: CHAR, characterClassId: CLASS_MAP, spellId: 2618971, id: 21171496, entityTypeId: 435869154 }]);
    expect(ddb.bodies("PUT spell/prepared")).toEqual([{ characterId: CHAR, spellId: 2618900, characterClassId: CLASS_MAP, entityTypeId: 435869154, id: 21171070, prepared: true }]);
  });

  it("inventory: add, equip, rename, remove", async () => {
    const [mace] = await b.addItem(CHAR, "Mace", 1, { equipped: true, name: "Oath" });
    expect(mace).toEqual({ itemId: 1140695297, item: "Mace", name: "Oath", quantity: 1, equipped: true });
    await b.removeItem(CHAR, mace.itemId);
    expect(ddb.bodies("POST inventory/item")).toEqual([{ characterId: CHAR, equipment: [{ containerEntityId: CHAR, containerEntityTypeId: 1581111423, entityId: 12, entityTypeId: 1782728300, quantity: 1 }] }]);
    expect(ddb.bodies("PUT inventory/item/equipped")).toEqual([{ characterId: CHAR, id: 1140695297, value: true }]);
    expect(ddb.bodies("PUT custom/value")).toEqual([{ characterId: CHAR, typeId: 8, value: "Oath", notes: null, valueId: "1140695297", valueTypeId: "1439493548", contextId: null, contextTypeId: null, partyId: null }]);
    expect(ddb.bodies("DELETE inventory/item")).toEqual([{ characterId: CHAR, id: 1140695297, removeContainerContents: false }]);
  });
});

describe("names", () => {
  beforeEach(async () => { await b.createCharacter("zz test"); ddb.calls.length = 0; });

  it("an ambiguous name writes nothing and lists the ids", async () => {
    await expect(b.setClass(CHAR, "Cleric", 5)).rejects.toThrow(/ambiguous.*value: "3"\} \(source 1\).*value: "2190877"\} \(source 145\)/);
    expect(ddb.calls).toEqual([]);
  });

  it("an unknown name lists what exists; a bad subclass stops before the class is added", async () => {
    await expect(b.setClass(CHAR, "Clerk", 5)).rejects.toThrow(/no class matches "Clerk".*Wizard/);
    await expect(b.setClass(CHAR, cleric, 5, "Champion")).rejects.toThrow(/no Cleric subclass matches/);
    expect(ddb.calls).toEqual([]);
  });

  it("only offers a choice's own options, and flags repeated labels", async () => {
    await b.setClass(CHAR, cleric, 5);
    await b.setBackground(CHAR, "Acolyte");
    const { choices } = await b.listChoices(CHAR);
    const options = (id: string) => choices.find((c) => c.choiceId === id)?.options;
    expect(options("skill")).toEqual(["Medicine", "Religion"]);
    expect(options("subclass")).toEqual(["Life Domain", "Light Domain"]);
    expect(options("asi")).toBe("any of 3 feats, by name");
    expect(options("bg")).toEqual([{ label: "Wisdom", value: "3784" }, { label: "Wisdom", value: "3799" }]);
    expect(choices.find((c) => c.choiceId === "skill")?.from).toBe("Cleric: Core Cleric Traits");
    await expect(b.answerChoice(CHAR, "skill", "Not offered here")).rejects.toThrow(/no option/);
    await expect(b.answerChoice(CHAR, "bg", "Wisdom")).rejects.toThrow(/ambiguous/);
  });
});

describe("failures say what state the character is in", () => {
  it("create: names the character that already exists", async () => {
    ddb.failing.add("PUT description/name");
    await expect(b.createCharacter("zz test")).rejects.toThrow(/Character 175002454 was created\. Do not create it again.*parameters provided are invalid/);
  });

  it("class, scores and items", async () => {
    await b.createCharacter("zz test");
    ddb.failing.add("PUT class/level").add("PUT character/ability-score").add("PUT inventory/item/equipped");
    await expect(b.setClass(CHAR, cleric, 5)).rejects.toThrow(/has Cleric at level 1; calling ddb_set_character_class again is safe/);
    await expect(b.setAbilityScores(CHAR, SCORES)).rejects.toThrow(/some may be blank/);
    await expect(b.addItem(CHAR, "Mace", 1, { equipped: true })).rejects.toThrow(/Mace was added as item 1140695297\. Do not add it again/);
  });

  it("a write DDB accepts but does not store is an error", async () => {
    await b.createCharacter("zz test");
    ddb.ignoring.add("PUT background").add("PUT class/feature/choice");
    await expect(b.setBackground(CHAR, "Acolyte")).rejects.toThrow(/reads back differently: background id: asked 406478, sheet has null/);
    await b.setClass(CHAR, cleric, 1);
    await expect(b.answerChoice(CHAR, "skill", "Medicine")).rejects.toThrow(/reads back differently/);
  });

  it("follows a choice whose id changes when it is answered, and can change the answer", async () => {
    await b.createCharacter("zz test");
    await b.setClass(CHAR, cleric, 1);
    expect((await b.answerChoice(CHAR, "3-1675300", "Protector")).answered.option).toBe("Protector");
    const again = (await b.listChoices(CHAR, true)).choices.find((c) => c.answer === "Protector")!;
    expect(again.choiceId).toBe("3-1675300-538848797");
    expect((await b.answerChoice(CHAR, again.choiceId, "Thaumaturge")).answered.option).toBe("Thaumaturge");
  });

  it("lists a setting-book system's choices as optional and does not count them as pending", async () => {
    await b.createCharacter("zz test");
    await b.setClass(CHAR, cleric, 1);
    const { choices, pendingChoices } = await b.listChoices(CHAR);
    expect(choices.find((c) => c.from === "Dark Bargain")?.optional).toBe(true);
    expect(pendingChoices).toBe(choices.filter((c) => !c.optional).length);
  });

  it("a species' ability increases stop being required once the background brings its own", async () => {
    await b.createCharacter("zz test");
    await b.setSpecies(CHAR, "Elf");
    const optional = async () => (await b.listChoices(CHAR)).choices.find((c) => c.choiceId === "species-asi")?.optional;
    expect(await optional()).toBe(false);
    await b.setBackground(CHAR, "Acolyte");
    expect(await optional()).toBe(true);
  });

  it("delete needs the exact current name", async () => {
    await b.createCharacter("zz test");
    await expect(b.deleteCharacter(CHAR, "Someone Else")).rejects.toThrow(/Nothing was deleted/);
    expect(ddb.bodies("DELETE character")).toEqual([]);
    await b.deleteCharacter(CHAR, "zz test");
    expect(ddb.bodies("DELETE character")).toEqual([{ characterId: CHAR }]);
  });
});
