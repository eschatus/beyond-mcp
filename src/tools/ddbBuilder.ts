import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import * as builder from "../bridge/ddb-builder.js";
import { rtGetRawCharacter } from "../bridge/ddb-rt.js";
import { text } from "./helpers.js";

// Character-building tools (#17). The write tools register only with DDB_WRITES=enabled, like every
// other write; listing choices is a read, so it is always on.

const ddbCharId = z.number().int().positive();
const ref = (what: string) => z.union([z.string(), z.object({ value: z.string() })])
  .describe(`${what} by exact name (case-insensitive), or {value: "<id>"} when the name repeats, e.g. a 2014 and a 2024 version. An ambiguous name fails and lists the ids.`);
const json = (x: unknown) => text(JSON.stringify(x));
const score = z.number().int().min(1).max(30);

export function registerDdbBuilderReadTools(server: McpServer): void {
  server.tool(
    "ddb_list_character_choices",
    "List the builder choices a D&D Beyond character still has to make (skills, feats, subclass, masteries, languages, ability increases, …) with their options, plus what the build is missing and the inventory item ids. Answer them with ddb_answer_character_choice. Answering one choice can add others, so list again until only optional ones are left (pendingChoices is 0).",
    { ddbCharId, all: z.boolean().optional().describe("Include choices already answered (default false: pending only).") },
    async ({ ddbCharId, all }) => {
      const listed = await builder.listChoices(ddbCharId, all);
      return json({ ...listed, inventory: builder.listInventory(await rtGetRawCharacter(ddbCharId)) });
    },
  );
}

export function registerDdbBuilderTools(server: McpServer): void {
  server.tool(
    "ddb_create_character",
    "Create a new D&D Beyond character on the account and return its id. Then set species, class, background and ability scores, and answer the pending choices. If this fails after the character exists, the error gives its id: continue with that id instead of creating another.",
    {
      name: z.string().trim().min(1),
      sourceCategoryIds: z.array(z.number().int().positive()).min(1).optional().describe("D&D Beyond source-category ids to switch on; every other category is switched off. Omit to keep the account's defaults."),
    },
    async ({ name, sourceCategoryIds }) => json(await builder.createCharacter(name, sourceCategoryIds)),
  );

  server.tool(
    "ddb_delete_character",
    "Permanently delete a D&D Beyond character, e.g. to clean up a failed build. `name` must match the character's current name exactly, or nothing is deleted.",
    { ddbCharId, name: z.string() },
    async ({ ddbCharId, name }) => json(await builder.deleteCharacter(ddbCharId, name)),
  );

  server.tool(
    "ddb_set_character_species",
    "Set a character's species. Replaces the current one and its choices.",
    { ddbCharId, species: ref("Species") },
    async ({ ddbCharId, species }) => json(await builder.setSpecies(ddbCharId, species)),
  );

  server.tool(
    "ddb_set_character_background",
    "Set a character's background. Replaces the current one and its choices. Ability increases and other options it offers become pending choices.",
    { ddbCharId, background: ref("Background") },
    async ({ ddbCharId, background }) => json(await builder.setBackground(ddbCharId, background)),
  );

  server.tool(
    "ddb_set_character_class",
    "Give a character a class at a level, optionally with its subclass. Adds the class if the character doesn't have it (a second class multiclasses), otherwise changes its level. To replace a class, remove the old one with ddb_remove_character_class.",
    { ddbCharId, class: ref("Class"), level: z.number().int().min(1).max(20), subclass: ref("Subclass").optional() },
    async (a) => json(await builder.setClass(a.ddbCharId, a.class, a.level, a.subclass)),
  );

  server.tool(
    "ddb_remove_character_class",
    "Remove a class, with its levels and choices, from a character.",
    { ddbCharId, class: ref("Class") },
    async (a) => json(await builder.removeClass(a.ddbCharId, a.class)),
  );

  server.tool(
    "ddb_set_ability_scores",
    "Set all six BASE ability scores, switching the character to manual scores. Give the scores before background, species and feat increases: those are choices, answered with ddb_answer_character_choice, and D&D Beyond adds them on top.",
    { ddbCharId, strength: score, dexterity: score, constitution: score, intelligence: score, wisdom: score, charisma: score },
    async ({ ddbCharId, ...scores }) => json(await builder.setAbilityScores(ddbCharId, scores)),
  );

  server.tool(
    "ddb_answer_character_choice",
    "Answer one builder choice from ddb_list_character_choices. Also changes an answer already given. D&D Beyond may not enforce prerequisites, so pick legal options.",
    { ddbCharId, choiceId: z.string().describe("choiceId from ddb_list_character_choices."), option: ref("The option") },
    async ({ ddbCharId, choiceId, option }) => json(await builder.answerChoice(ddbCharId, choiceId, option)),
  );

  server.tool(
    "ddb_set_character_spell",
    "Add a spell to a character's class list, or prepare/unprepare one. Use add for cantrips, known spells and a wizard's spellbook. Classes that prepare from their whole list (e.g. cleric, druid) need only prepare.",
    {
      ddbCharId, spell: ref("Spell"), action: z.enum(["add", "prepare", "unprepare"]),
      class: ref("Which of the character's classes").optional(),
    },
    async (a) => json(await builder.setSpell(a.ddbCharId, a.spell, a.action, a.class)),
  );

  server.tool(
    "ddb_add_character_item",
    "Add an item to a character's inventory, optionally equipped and renamed. Returns the new inventory itemId.",
    {
      ddbCharId, item: ref("Item"), quantity: z.number().int().min(1).optional().describe("Default 1."),
      equipped: z.boolean().optional(), name: z.string().trim().min(1).optional().describe("Custom name to show on the sheet."),
    },
    async ({ ddbCharId, item, quantity, equipped, name }) => json(await builder.addItem(ddbCharId, item, quantity ?? 1, { equipped, name })),
  );

  server.tool(
    "ddb_update_character_item",
    "Equip, unequip or rename an inventory item. itemId comes from ddb_add_character_item or ddb_list_character_choices.",
    { ddbCharId, itemId: z.number().int().positive(), equipped: z.boolean().optional(), name: z.string().trim().min(1).optional() },
    async ({ ddbCharId, itemId, equipped, name }) => {
      if (equipped === undefined && name === undefined) return text("Nothing to do: pass equipped and/or name.");
      return json(await builder.updateItem(ddbCharId, itemId, { equipped, name }));
    },
  );

  server.tool(
    "ddb_remove_character_item",
    "Remove an item from a character's inventory.",
    { ddbCharId, itemId: z.number().int().positive() },
    async ({ ddbCharId, itemId }) => json(await builder.removeItem(ddbCharId, itemId)),
  );
}
