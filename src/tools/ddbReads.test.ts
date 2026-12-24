import { describe, it, expect, vi, beforeEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

// Tool-level tests: real tools and mappers over a mocked transport.
const rt = vi.hoisted(() => ({
  rtGetRawCharacter: vi.fn(), rtGetMonster: vi.fn(), rtGetCampaignCharacters: vi.fn(), rtRawFetch: vi.fn(),
}));
vi.mock("../bridge/ddb-rt.js", async (original) => ({
  ...(await original<object>()), ...rt, rtGetDamageAdjustments: async () => null,
}));
vi.mock("../bridge/ddb-gamelog.js", async (original) => ({
  ...(await original<object>()),
  DdbGameLogPump: class {
    constructor(private o: { onRoll: (m: unknown) => void }) {}
    async start() { this.o.onRoll({ id: "r1", data: { action: "Stealth", rolls: [] } }); }
    stop() {}
    status() { return { state: "connected", failures: 0, lastError: null }; }
  },
}));

import { buildServer } from "../server.js";
import { clearSheetCacheForTests } from "../bridge/ddb-spell-lookup.js";

async function callRaw(name: string, args: Record<string, unknown>) {
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await buildServer().connect(st);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(ct);
  const res = await client.callTool({ name, arguments: args });
  await client.close();
  return { isError: res.isError === true, text: (res.content as Array<{ text: string }>)[0].text };
}
const call = async (name: string, args: Record<string, unknown> = {}) => JSON.parse((await callRaw(name, args)).text);

const spell = (id: number, name: string, extra: object = {}) => ({
  id, name, level: 5, school: "Conjuration", description: "<p>Fog.</p><p>It <em>moves</em>.</p>",
  activation: { activationTime: 1, activationType: 1 }, range: { origin: "Ranged", rangeValue: 120, aoeType: "Sphere", aoeValue: 20 },
  duration: { durationInterval: 10, durationUnit: "Minute", durationType: "Concentration" },
  components: [1, 2, 3], componentsDescription: "a pinch", concentration: true, ritual: false, isHomebrew: false, isLegacy: false, ...extra,
});

const sheet = (over: object = {}) => ({
  id: 1, name: "Aria", baseHitPoints: 25, bonusHitPoints: null, overrideHitPoints: null, removedHitPoints: 8, temporaryHitPoints: 0, conditions: [],
  stats: [8, 14, 12, 18, 13, 10].map((value, i) => ({ id: i + 1, value })), overrideStats: [],
  modifiers: { feat: [{ type: "bonus", subType: "passive-perception", value: 5 }], class: [{ type: "proficiency", subType: "perception", value: null }] },
  classes: [{
    level: 3, definition: { name: "Fighter" }, classFeatures: [
      { definition: { name: "Second Wind", requiredLevel: 1, description: "<p>Heal.</p>" } },
      { definition: { name: "Extra Attack", requiredLevel: 5, description: "" } },
      { definition: { name: "Hidden", requiredLevel: 1, hideInSheet: true, description: "" } },
    ],
  }],
  options: { class: [{ definition: { name: "Dueling", description: "<p>+2 damage.</p>" } }], race: null },
  feats: [{ definition: { name: "Alert", description: "<p>Fast.</p>" } }],
  race: { racialTraits: [{ definition: { name: "Darkvision", description: "<p>60 ft.</p>" } }] },
  actions: {
    race: null,
    class: [{ name: "Second Wind", description: "<p>Take [action]Hide;the Hide action[/action].</p>", activation: { activationType: 3 }, saveStatId: null, fixedSaveDc: null }],
    feat: [{ name: "Odd", snippet: "s", activation: { activationType: 99 }, saveStatId: 5, fixedSaveDc: 13 }],
  },
  customActions: [{ name: "Trick", activationType: 4 }],
  classSpells: [{ spells: [{ definition: spell(10, "Cloudkill"), prepared: true }, { definition: spell(11, "Hunter’s Mark"), alwaysPrepared: true }] }],
  spells: { race: [{ definition: spell(12, "Misty Step", { activation: { activationTime: 1, activationType: 3 }, components: [1], componentsDescription: "", duration: { durationInterval: 0, durationUnit: null, durationType: "Instantaneous" }, range: { origin: "Self", rangeValue: null } }), prepared: false }], class: null },
  ...over,
});

const scds = (body: object, ok = true, status = 200) =>
  rt.rtRawFetch.mockResolvedValue({ ok, status, json: async () => body, text: async () => "down" });
const ATTACK = { name: "Longsword", toHit: 7, damage: { type: "Slashing", value: { diceString: "1d8", fixedValue: 4 } }, saveInfo: null, range: null };

beforeEach(() => {
  for (const f of Object.values(rt)) f.mockReset();
  clearSheetCacheForTests();
  rt.rtGetRawCharacter.mockImplementation(async (id: number) => sheet({ id }));
  scds({ foundCharacters: [{ characterId: 1, armorClass: 19, attacks: [ATTACK] }] });
});

describe("ddb_get_character", () => {
  it("reports the computed AC and a derived passive perception, and full agrees with slim", async () => {
    const r = await call("ddb_get_character", { ddbCharId: 1, full: true });
    expect(r).toMatchObject({ armorClass: 19, passivePerception: 10 + 1 + 2 + 5, maxHp: 28, currentHp: 20 });
    expect(r.armorClassError).toBeUndefined();
    expect(r.stats).toMatchObject({ armorClass: 19, passivePerception: 18, hp: { max: 28 } });
  });

  it("says why AC is missing instead of inventing 10, and still answers the rest", async () => {
    scds({}, false, 503);
    const r = await call("ddb_get_character", { ddbCharId: 1, full: true });
    expect(r).toMatchObject({ armorClass: null, armorClassError: "ddb-scds 503: down", maxHp: 28 });
    expect(r.stats.armorClass).toBeNull();
    scds({ foundCharacters: [] });
    expect((await call("ddb_get_character", { ddbCharId: 1 })).armorClassError).toMatch(/no snapshot for character 1/);
  });
});

describe("ddb_get_character_actions", () => {
  it("pairs SCDS attacks with every action bucket on the sheet", async () => {
    const r = await call("ddb_get_character_actions", { ddbCharId: 1 });
    expect(r.attacks).toEqual([{ name: "Longsword", toHit: 7, damage: ATTACK.damage }]);
    expect(r.actions).toEqual([
      { name: "Second Wind", source: "class", activationType: "bonus action" },
      { name: "Odd", source: "feat", activationType: "activation type 99" },
      { name: "Trick", source: "custom", activationType: "reaction" },
    ]);
  });
  it("full adds saves and unwrapped text; a failed attack service is reported", async () => {
    scds({}, false, 500);
    const r = await call("ddb_get_character_actions", { ddbCharId: 1, full: true });
    expect(r).toMatchObject({ attacks: null, attacksError: "ddb-scds 500: down" });
    expect(r.actions[0].description).toBe("Take the Hide action.");
    expect(r.actions[1]).toMatchObject({ saveStat: "wis", saveDc: 13, description: "s" });
  });
});

describe("ddb_get_character_features", () => {
  it("lists only what the character has at this level", async () => {
    expect((await call("ddb_get_character_features", { ddbCharId: 1 })).features).toEqual([
      { name: "Second Wind", source: "class", className: "Fighter" },
      { name: "Dueling", source: "class", chosenOption: true },
      { name: "Alert", source: "feat" },
      { name: "Darkvision", source: "race" },
    ]);
  });
  it("leaves out setting-book feats the character never took up", async () => {
    const disguise = (id: number, name: string) => ({ definition: { id, name, categories: [{ tagName: "__DISGUISE_FEAT" }] } });
    rt.rtGetRawCharacter.mockResolvedValue(sheet({
      feats: [disguise(1, "Dark Bargain"), disguise(2, "Weapon Mastery"), disguise(3, "Circle Magic")],
      choices: { feat: [{ componentId: 1, optionValue: null }, { componentId: 2, optionValue: null }, { componentId: 2, optionValue: 7 }] },
    }));
    const { features } = await call("ddb_get_character_features", { ddbCharId: 1 });
    expect(features.filter((f: any) => f.source === "feat").map((f: any) => f.name)).toEqual(["Weapon Mastery", "Circle Magic"]);
  });

  it("full adds descriptions", async () => {
    expect((await call("ddb_get_character_features", { ddbCharId: 1, full: true })).features[0].description).toBe("Heal.");
  });
});

describe("ddb_lookup_spell", () => {
  const roster = (n: number) => rt.rtGetCampaignCharacters.mockResolvedValue(Array.from({ length: n }, (_, i) => ({ id: i + 1, characterName: `C${i + 1}`, characterAvatarUrl: null })));
  const lookup = (name: string) => call("ddb_lookup_spell", { name, campaignId: "9" });

  it("renders an exact match, ignoring case, spaces and punctuation, and says who has it", async () => {
    roster(2);
    const r = await lookup("cloud KILL");
    expect(r).toMatchObject({ match: "exact", sheetsSearched: 2 });
    expect(r.spells).toHaveLength(1);
    expect(r.spells[0]).toMatchObject({
      name: "Cloudkill", castingTime: "1 action", range: "Ranged 120 ft. (20-ft. sphere)", components: "V, S, M (a pinch)",
      duration: "Concentration, up to 10 minutes", text: "Fog.\nIt moves.",
      onSheets: [{ characterId: 1, name: "C1", source: "class", prepared: true }, { characterId: 2, name: "C2", source: "class", prepared: true }],
    });
    expect((await lookup("hunters mark")).match).toBe("exact");
  });

  it("keeps a reaction's trigger, and finds names in other scripts", async () => {
    roster(1);
    const cast = (extra: object) => ({ definition: spell(20, "Щит", { activation: { activationTime: 1, activationType: 4 }, ...extra }), prepared: true });
    rt.rtGetRawCharacter.mockResolvedValue(sheet({ classSpells: [{ spells: [cast({ castingTimeDescription: "which you take when you are hit" })] }] }));
    const r = await lookup("щит");
    expect(r.match).toBe("exact");
    expect(r.spells[0].castingTime).toBe("1 reaction, which you take when you are hit");
  });

  it("falls back to a partial match, then to near names", async () => {
    roster(1);
    expect((await lookup("misty")).spells[0]).toMatchObject({ name: "Misty Step", castingTime: "1 bonus action", range: "Self", duration: "Instantaneous" });
    expect(await lookup("Cloudkil1")).toMatchObject({ match: "none", spells: [], suggestions: ["Cloudkill"] });
    expect(await lookup("Wish")).toMatchObject({ match: "none", suggestions: [] });
  });

  it("returns both versions of a spell, and only names when too many match", async () => {
    roster(1);
    rt.rtGetRawCharacter.mockResolvedValue(sheet({ classSpells: [{ spells: [[1, "Bane"], [2, "Bane"], [3, "Fire A"], [4, "Fire B"], [5, "Fire C"], [6, "Fire D"]].map(([id, n]) => ({ definition: spell(id as number, n as string, { isLegacy: id === 2 }) })) }], spells: {} }));
    expect((await lookup("bane")).spells.map((s: { legacy: boolean }) => s.legacy)).toEqual([false, true]);
    expect(await lookup("fire")).toMatchObject({ match: "partial", spells: [], suggestions: ["Fire A", "Fire B", "Fire C", "Fire D"] });
  });

  it("names sheets it could not read, retries them next time, and caches the rest", async () => {
    roster(2);
    rt.rtGetRawCharacter.mockImplementation(async (id: number) => { if (id === 2) throw new Error("ddb-rt → 403"); return sheet({ id }); });
    const r = await lookup("cloudkill");
    expect(r).toMatchObject({ match: "exact", sheetsSearched: 1, unreadable: [{ characterId: 2, name: "C2" }] });
    await lookup("cloudkill");
    expect(rt.rtGetRawCharacter.mock.calls.map((c) => c[0])).toEqual([1, 2, 2]);
  });

  it("errors when every sheet fails, rather than reporting no such spell", async () => {
    roster(2);
    rt.rtGetRawCharacter.mockRejectedValue(new Error("cookie was rejected"));
    expect(await callRaw("ddb_lookup_spell", { name: "cloudkill", campaignId: "9" })).toMatchObject({ isError: true, text: expect.stringContaining("cookie was rejected") });
  });
});

describe("ddb_get_monster saves and text blocks", () => {
  const RAW = {
    id: 5, name: "Boss", averageHitPoints: 200, armorClass: 18, challengeRatingId: 21, largeAvatarUrl: null,   // CR 17 → PB +6
    stats: [26, 10, 23, 7, 15, 18].map((value, i) => ({ statId: i + 1, value })),
    savingThrows: [{ statId: 3, bonusModifier: null }, { statId: 5, bonusModifier: 1 }],
    passivePerception: 12, sensesHtml: "<p>Darkvision&nbsp;60 ft.</p>", skillsHtml: `<a href="x">Stealth</a> +6`,
    languages: [{ languageId: 1, notes: "" }, { languageId: 99999 }], languageNote: "telepathy 60 ft.",
  };
  it("adds final saves to the compact snapshot, proficiency and extra bonus included", async () => {
    rt.rtGetMonster.mockResolvedValue(RAW);
    expect(await call("ddb_get_monster", { nameOrId: 5 })).toEqual({
      id: 5, name: "Boss", averageHitPoints: 200, armorClass: 18, challengeRating: "17",
      saves: { str: 8, dex: 0, con: 12, int: -2, wis: 9, cha: 4 },
    });
  });
  it("full carries senses, skills and languages, showing an unknown language id", async () => {
    rt.rtGetMonster.mockResolvedValue(RAW);
    expect(await call("ddb_get_monster", { nameOrId: 5, full: true })).toMatchObject({
      saveProficiencies: ["con", "wis"], passivePerception: 12, senses: "Darkvision 60 ft.", skills: "Stealth +6",
      languages: "Common, #99999; telepathy 60 ft.",
    });
  });
  it.each([[2, 2], [9, 3], [35, 9]])("uses the CR's proficiency bonus (challengeRatingId %i → +%i)", async (challengeRatingId, pb) => {
    rt.rtGetMonster.mockResolvedValue({ ...RAW, challengeRatingId, savingThrows: [{ statId: 2 }] });
    expect((await call("ddb_get_monster", { nameOrId: 5 })).saves.dex).toBe(pb);
  });
  it("gives null, not the bare modifier, for a proficient save with an unknown CR", async () => {
    rt.rtGetMonster.mockResolvedValue({ ...RAW, challengeRatingId: 999 });
    expect((await call("ddb_get_monster", { nameOrId: 5 })).saves).toMatchObject({ str: 8, con: null, wis: null });
  });
});

describe("ddb_poll_rolls", () => {
  it("answers in the same shape before, during and after a pump, and still drains after a stop", async () => {
    expect(await call("ddb_poll_rolls")).toEqual({ rolls: [], cursor: 0, missed: 0, pump: { state: "stopped", failures: 0, lastError: null } });
    await callRaw("start_ddb_roll_pump", { gameId: "9" });
    expect((await call("ddb_poll_rolls")).pump.state).toBe("connected");
    await callRaw("stop_ddb_roll_pump", {});
    const after = await call("ddb_poll_rolls");
    expect(after).toMatchObject({ cursor: 1, missed: 0, pump: { state: "stopped" } });
    expect(after.rolls).toHaveLength(1);
    expect(await call("ddb_poll_rolls", { after: 1 })).toMatchObject({ rolls: [], cursor: 1 });
  });
});
