import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getCharacter } from "../bridge/dndbeyond.js";
import { rtGetCharacterSnapshot } from "../bridge/ddb-scds.js";
import { characterActions, characterFeatures } from "../bridge/ddb-sheet.js";
import { lookupSpell } from "../bridge/ddb-spell-lookup.js";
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
    "Get a spell's full text by name (\"what does Cloudkill do?\"), with level, casting time, range, components, duration and who has it. Searches the spells on the PARTY'S SHEETS, not the whole compendium: match \"none\" means nobody in the campaign has it, not that it doesn't exist. Ignores case, spaces and punctuation. Exact match first, then partial; otherwise `suggestions` lists near names. Returns one entry per version if the party holds both the 2014 (legacy) and 2024 text.",
    { name: z.string().min(1), campaignId: z.string().optional().describe("Campaign whose sheets to search. Defaults to DDB_CAMPAIGN_ID.") },
    async ({ name, campaignId }) => {
      const id = campaignId ?? defaultCampaignId();
      if (!id) return text("No campaignId given and DDB_CAMPAIGN_ID is not set — pass campaignId (find it with ddb_list_campaigns).");
      return text(JSON.stringify(await lookupSpell(name, id)));
    },
  );
}
