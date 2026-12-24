import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getCharacter } from "../bridge/dndbeyond.js";
import { rtGetCharacterSnapshot } from "../bridge/ddb-scds.js";
import { characterActions, characterFeatures } from "../bridge/ddb-sheet.js";
import { lookupSpell } from "../bridge/ddb-spell-lookup.js";
import { KINDS, lookupCompendium } from "../bridge/ddb-compendium.js";
import { defaultCampaignId, text } from "./helpers.js";

// What a character can DO and what it SAYS: actions, features and spell text. All reads.
export function registerDdbSheetTools(server: McpServer): void {
  server.tool(
    "ddb_get_character_actions",
    "List what a character can do: `attacks` (weapon/spell attacks with D&D Beyond's own computed to-hit and damage) and `actions` (class, race, feat, item and custom actions, with activationType such as \"bonus action\"). full:true adds save info and range to attacks, and save stat, fixed save DC and description text to actions. If the attack service can't answer, attacks is null and attacksError says why.",
    { ddbCharId: z.number().int().positive(), full: z.boolean().optional().describe("Add saves, ranges and description text (default false).") },
    async ({ ddbCharId, full }) => {
      const [raw, { snapshot, error }] = await Promise.all([getCharacter(ddbCharId), rtGetCharacterSnapshot(ddbCharId)]);
      const attacks = snapshot?.attacks?.map((a) => ({
        name: a.name, toHit: a.toHit, damage: a.damage, ...(full ? { saveInfo: a.saveInfo, range: a.range } : {}),
      })) ?? null;
      return text(JSON.stringify({
        id: raw.id, name: raw.name, attacks,
        ...(attacks ? {} : { attacksError: error ?? "the snapshot carried no attacks" }),
        actions: characterActions(raw, full),
      }));
    },
  );

  server.tool(
    "ddb_get_character_features",
    "List the class features, feats and racial traits a character has at their current level, with source (class/feat/race). Picks made within a class feature (fighting style, invocation, …) carry chosenOption. full:true adds each one's description as plain text; that is long, so prefer the default to find a name first.",
    { ddbCharId: z.number().int().positive(), full: z.boolean().optional().describe("Add description text (default false: names and sources only).") },
    async ({ ddbCharId, full }) => {
      const raw = await getCharacter(ddbCharId);
      return text(JSON.stringify({ id: raw.id, name: raw.name, features: characterFeatures(raw, full) }));
    },
  );

  server.tool(
    "ddb_lookup_spell",
    "Get a spell's full text by name (\"what does Cloudkill do?\"), with level, casting time, range, components and duration. Searches the campaign's sheets first, so `onSheets` says who has it; if nobody has that exact spell it searches the whole compendium (compendiumSearched: true, onSheets empty; the first such lookup takes a few seconds). Ignores case, spaces and punctuation. Exact match first, then partial; otherwise `suggestions` lists near names. There can be one entry per version, 2014 (legacy) and 2024. For feats, items, class features and rules use ddb_lookup.",
    { name: z.string().min(1), campaignId: z.string().optional().describe("Campaign whose sheets to search first. Defaults to DDB_CAMPAIGN_ID; with neither, only the compendium is searched.") },
    async ({ name, campaignId }) => text(JSON.stringify(await lookupSpell(name, campaignId ?? defaultCampaignId()))),
  );

  server.tool(
    "ddb_lookup",
    "Get the text of a feat, item (magic or mundane), class or subclass feature, species trait, or rule by name: \"what does Sentinel do\", \"Cloak of Displacement\", \"Sneak Attack\", \"how does Grappled work\", \"Topple\". Rules cover the 2024 glossary (conditions, actions, areas, …), weapon properties and masteries, cover and damage types. Searches the whole compendium this D&D Beyond account can see, not the party. Exact match first, then partial; otherwise `suggestions`. Several entries can share a name (5e and 5.5e editions, different classes): each says its kind, edition and from. The first lookup of a kind takes a few seconds. For spells use ddb_lookup_spell; for monsters ddb_get_monster.",
    {
      name: z.string().min(1),
      kind: z.enum(KINDS).optional().describe("Search one kind only: feat, item, feature (class/subclass), trait (species) or rule. Faster, and settles a shared name. Default: all."),
      from: z.string().optional().describe("Only features or traits of this class, subclass or species, e.g. \"Rogue\"."),
    },
    async ({ name, kind, from }) => text(JSON.stringify(await lookupCompendium(name, { kind, from }))),
  );
}
