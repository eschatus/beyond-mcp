# Character builder protocol (#17)

Routes the site's own character builder uses, from one recorded session (2026-12-23, a 2024 cleric
taken to level 5; how to record another: `ddb-builder-capture.md`). Implemented in
`src/bridge/ddb-builder.ts`. All are on `character-service /character/v5/`, take the usual bearer JWT,
and carry `characterId` in the body (omitted below).

| Change | Method + route | Body |
|---|---|---|
| Create | POST `builder/standard-build` | `{showHelpText:false}` (no `characterId`; verified earlier, not in this capture) |
| Name | PUT `description/name` | `{name}` |
| Sources | PUT `character/source-categories` | `{activeSourceCategories:[id]}` (the whole set) |
| Add class | POST `class` | `{classId, level:1}` |
| Class level | PUT `class/level` | `{classId, classMappingId, level}` |
| Remove class | DELETE `class` | `{characterClassId, newCharacterXp:null}` |
| Class choice | PUT `class/feature/choice` | `{classId, classMappingId, classFeatureId, type, choiceKey, choiceValue, parentChoiceId}` |
| Species | PUT `race` | `{entityRaceId, entityRaceTypeId}` |
| Species choice | PUT `race/trait/choice` | `{racialTraitId, type, choiceKey, choiceValue}` |
| Background | PUT `background` | `{backgroundId}` |
| Background choice | PUT `background/choice` | `{type, choiceKey, choiceValue}` |
| Feat choice | PUT `feat/choice` | `{id: featId, type, choiceKey, choiceValue}` |
| Score method | PUT `character/ability-score/type` | `{abilityScoreType}`: 1 standard array, 2 manual |
| One score | PUT `character/ability-score` | `{statId: 1-6, type:1, value}` |
| Add spell | POST `spell` | `{characterClassId, spellId, id, entityTypeId}` |
| Prepare spell | PUT `spell/prepared` | the same plus `{prepared}` |
| Add item | POST `inventory/item` | `{equipment:[{containerEntityId: characterId, containerEntityTypeId:1581111423, entityId, entityTypeId, quantity}]}` |
| Equip | PUT `inventory/item/equipped` | `{id, value}` |
| Rename item | PUT `custom/value` | `{typeId:8, value, notes:null, valueId, valueTypeId, contextId:null, contextTypeId:null, partyId:null}` |
| Remove item | DELETE `inventory/item` | `{id, removeContainerContents:false}` |
| Delete character | DELETE `character` | `{}` |

## Things that are easy to get wrong

- `classMappingId` / `characterClassId` is the class's row on this character (`classes[].id`), not the class.
- **A subclass is a class choice** (type 7, value = subclass id), and so is a level-4 feat (type 6,
  value = feat id). Their options are not on the sheet: they come from `game-data/subclasses` and `feats`.
- After a subclass is set, `classId` in a class choice is the **subclass's** id, even for a base-class
  feature. One recorded call shows this; the subclass choice itself used the base class's id.
- `choiceValue` was a number for class and species, a string for feats, and both for backgrounds. We
  send a number for backgrounds.
- **Switching to manual scores blanks all six.** With one missing the sheet will not open, so write all six.
- Names repeat across the 2014 and 2024 rules, and item ids repeat across armor, weapons and gear, so
  an item is `entityTypeId:id` and a species `entityRaceTypeId:entityRaceId`.

## Inferred, not in the capture

Redaction hid string values, so these come from elsewhere. The live check exercises the first four, and
every write is read back, so a wrong one fails with an error.

- `choiceKey` is the choice's `id` on the sheet (live-verified). Answering an option choice renames it
  (`3-1675300` → `3-1675300-538848797`), so read it back by component, type and the first two segments.
- For a class that prepares from its whole list, `game-data/spells` lists only the cantrips; the levelled
  spells are in `game-data/always-known-spells` (live-verified for the 2024 cleric).
- Setting-book systems arrive as feats tagged `__DISGUISE_FEAT` with unanswered choices that nobody has
  to answer. A 2024 species' `__INITIAL_ASI` trait does not count when the background has its own.
- A choice's options are the `choiceDefinitions` entry whose id is `{componentTypeId}-{type}`, limited to
  `optionIds` (ddb-importer reads the sheet this way).
- A renamed item's `valueId` / `valueTypeId` are its inventory `id` / `entityTypeId`, as strings (ditto).
- A spell's `id` and `entityTypeId` are those of its `game-data/spells` entry; `spellId` is the definition's.
- Never recorded: a second class, a choice with a non-null `parentChoiceId`, and changing an existing
  subclass. They use the same routes.

Not captured, so no tool: joining a campaign, starting-equipment packages, currency, removing a spell.
