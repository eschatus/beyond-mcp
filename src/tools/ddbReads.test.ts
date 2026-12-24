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
import { clearCompendium } from "../bridge/ddb-compendium.js";
import { ajaxPost } from "../bridge/ddb-homebrew-core.js";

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
  clearCompendium();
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

describe("the compendium", () => {
  const src = (sourceId: number) => [{ sourceId }];
  const listing = (...names: Array<[number, string, object?]>) => names.map(([id, name, extra]) => ({ definition: spell(id, name, extra) }));
  const DATA: Record<string, unknown> = {
    "classes": [
      { id: 1, name: "Cleric", canCastSpells: true, sources: src(145), classFeatures: [{ id: 50, name: "Channel Divinity", requiredLevel: 2, description: "<p>Channel.</p>", moreDetailsUrl: "/classes/1-cleric#cd" }] },
      { id: 2, name: "Wizard", canCastSpells: true, sources: src(1), classFeatures: [] },
      { id: 3, name: "Rogue", sources: src(1), classFeatures: [{ id: 60, name: "Sneak Attack", requiredLevel: 1, description: "<p>Extra 1d6.</p>" }] },
    ],
    "spells 1": listing([100, "Guidance", { level: 0 }]),
    "always-known-spells 1": listing([101, "Bless", { level: 1 }]),
    "spells 2": listing([102, "Wish", { level: 9 }], [10, "Cloudkill"]),
    "subclasses 1": [{ id: 9, name: "Life Domain", sources: src(145), classFeatures: [{ id: 50, name: "Channel Divinity", description: "again" }, { id: 51, name: "Preserve Life", description: "<p>Heal.</p>" }] }],
    "subclasses 2": [], "subclasses 3": [],
    "feats": [
      { id: 41, name: "Sentinel", description: "<p>Old.</p>", sources: src(1), prerequisites: [] },
      { id: 42, name: "Sentinel", description: "<p>New.</p>", sources: src(145), prerequisites: [{ description: "Level 4+" }] },
    ],
    "items": [{ id: 5, name: "Cloak of Displacement", magic: true, type: "Wondrous item", rarity: "Rare", canAttune: true, description: "<p>Illusion.</p>", sources: src(145) }],
    "races": Array.from({ length: 8 }, (_, i) => ({ fullName: `Species ${i}`, sources: src(1), racialTraits: [{ definition: { name: "Languages", description: `Common and ${i}.` } }, { definition: { name: "Darkvision", description: "60 ft." } }] })),
    "rule-data": {
      rulesets: [{ id: 1, name: "5.5e" }, { id: 2, name: "5e" }], sources: [{ id: 145, rulesetId: 1 }, { id: 1, rulesetId: 2 }],
      weaponProperties: [{ name: "Topple", description: "<p>Prone.</p>" }, { name: "Next", description: "<p>Weapon.</p>" }], conditions: [{ definition: { name: "Grappled", description: "duplicate" } }], basicActions: [], rules: [],
    },
  };
  const GLOSSARY = `<h3 class="x" id="GrappledCondition" data-content-chunk-id="c1"><a href="#GrappledCondition"></a>Grappled [Condition]</h3><p>Speed 0.</p><h3 id="Next">Next</h3><p>n</p><!-- FOOTER --><p>junk</p>`;
  const down = new Set<string>();
  beforeEach(() => {
    down.clear();
    rt.rtRawFetch.mockImplementation(async (url: string) => {
      const u = new URL(url), path = u.pathname.split("/").pop()!, id = u.searchParams.get("classId") ?? u.searchParams.get("baseClassId");
      const key = id ? `${path} ${id}` : path;
      if (down.has(path)) return new Response("", { status: 503 });
      if (path === "rules-glossary") return new Response(GLOSSARY);
      if (!(key in DATA)) throw new Error(`unexpected fetch ${key}`);
      return new Response(JSON.stringify({ data: DATA[key] }));
    });
  });
  const lookup = (args: object) => call("ddb_lookup", args as Record<string, unknown>);

  it("finds a spell nobody has, with and without a campaign, and never fetches for one somebody has", async () => {
    rt.rtGetCampaignCharacters.mockResolvedValue([{ id: 1, characterName: "C1" }]);
    expect(await call("ddb_lookup_spell", { name: "cloudkill", campaignId: "9" })).not.toHaveProperty("compendiumSearched");
    expect(rt.rtRawFetch).not.toHaveBeenCalled();
    expect(await call("ddb_lookup_spell", { name: "wish", campaignId: "9" })).toMatchObject({ match: "exact", compendiumSearched: true, sheetsSearched: 1, spells: [{ name: "Wish", onSheets: [] }] });
    // Bless is only on the prepared-caster list.
    expect(await call("ddb_lookup_spell", { name: "bless" })).toMatchObject({ match: "exact", sheetsSearched: 0, spells: [{ id: 101 }] });
  });

  it("a campaign with no characters still gets the compendium", async () => {
    rt.rtGetCampaignCharacters.mockResolvedValue([]);
    expect(await call("ddb_lookup_spell", { name: "wish", campaignId: "9" })).toMatchObject({ match: "exact", sheetsSearched: 0 });
  });

  it("a homebrew write drops the cached lists", async () => {
    await lookup({ name: "sentinel", kind: "feat" });
    const feats = () => rt.rtRawFetch.mock.calls.filter(([u]) => u.includes("/feats")).length;
    await lookup({ name: "sentinel", kind: "feat" });
    expect(feats()).toBe(1);
    const site = { cookie: () => "t", fetch: async () => new Response(JSON.stringify({ RedirectUrl: "/x" })) };
    await ajaxPost(site as never, "/x", "test");
    await lookup({ name: "sentinel", kind: "feat" });
    expect(feats()).toBe(2);
  });

  it("says so when the compendium is down, instead of a conclusive miss", async () => {
    down.add("classes");
    rt.rtGetCampaignCharacters.mockResolvedValue([{ id: 1, characterName: "C1" }]);
    expect(await call("ddb_lookup_spell", { name: "wish", campaignId: "9" })).toMatchObject({ match: "none", compendiumError: expect.stringContaining("503") });
    expect((await callRaw("ddb_lookup_spell", { name: "wish" })).isError).toBe(true);
    down.clear();   // a failure is not cached
    expect((await call("ddb_lookup_spell", { name: "wish" })).match).toBe("exact");
  });

  it("returns every edition of a feat, and an item's details", async () => {
    expect((await lookup({ name: "sentinel" })).results).toEqual([
      { kind: "feat", name: "Sentinel", edition: "5e", text: "Old." },
      { kind: "feat", name: "Sentinel", edition: "5.5e", details: "Level 4+", text: "New." },
    ]);
    expect((await lookup({ name: "cloak of displacement" })).results[0]).toMatchObject({ kind: "item", details: "Wondrous item, Rare; requires attunement" });
  });

  it("finds class and subclass features once each", async () => {
    expect((await lookup({ name: "Channel Divinity" })).results).toEqual([
      { kind: "feature", name: "Channel Divinity", from: "Cleric", edition: "5.5e", details: "level 2", url: "https://www.dndbeyond.com/classes/1-cleric#cd", text: "Channel." }]);
    expect((await lookup({ name: "preserve life" })).results[0].from).toBe("Life Domain (Cleric)");
  });

  it("finds rules: the glossary first, rule-data for what it lacks", async () => {
    expect((await lookup({ name: "grappled" })).results).toEqual([{
      kind: "rule", name: "Grappled [Condition]", edition: "5.5e", text: "Speed 0.",
      url: "https://www.dndbeyond.com/sources/dnd/br-2024/rules-glossary#GrappledCondition",
    }]);
    expect((await lookup({ name: "topple", kind: "rule" })).results[0].text).toBe("Prone.");
    // A weapon property that shares a glossary name is a different rule: both come back.
    expect((await lookup({ name: "next" })).results).toMatchObject([{ text: "n" }, { text: "Weapon.", details: "weapon property" }]);
  });

  it("merges identical wording, and leaves text out when too many entries share a name", async () => {
    expect((await lookup({ name: "darkvision" })).results).toHaveLength(1);
    const many = await lookup({ name: "languages" });
    expect(many.results).toHaveLength(8);
    expect(many.results[0]).not.toHaveProperty("text");
    expect(many.note).toMatch(/Pass kind, or from/);
    expect((await lookup({ name: "languages", from: "species 3" })).results).toMatchObject([{ text: "Common and 3." }]);
  });

  it("suggests near names, and names a kind it could not search", async () => {
    down.add("items");
    expect(await lookup({ name: "sentinal" })).toMatchObject({ match: "none", suggestions: ["Sentinel"], unavailable: [{ kind: "item" }] });
    expect((await callRaw("ddb_lookup", { name: "x", kind: "item" })).isError).toBe(true);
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
