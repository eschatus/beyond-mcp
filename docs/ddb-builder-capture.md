# Capturing the character-builder routes (#17)

Building a character needs mutation routes whose bodies are not documented anywhere we have found.
Only `POST builder/standard-build` (create) is verified (`ddb-browserless-protocol.md`). No wrapper
ships until its body has been seen live, so the first step is one recorded builder session.

This needs a signed-in browser, so a human does it.

## Record

1. Signed in to dndbeyond.com, open a new tab, then DevTools → Network. Tick **Preserve log**.
2. Create a **throwaway** character named `zz beyond-mcp capture`, with the standard builder, and do
   each of these once:
   - preferences: change one source or ruleset toggle
   - class: add one, set level 5, pick a subclass, answer a skill choice, and take a feat at level 4
   - class: prepare or learn a spell (so use a caster, e.g. a cleric or wizard)
   - species: pick one that has a choice to answer (e.g. a lineage)
   - background: pick a 2024 one, then set its ability increases, feat and any language choice
   - abilities: set scores with standard array, then switch to manual and set one
   - equipment: add an armor and a weapon, equip both, rename one, remove another item
   - optional: join a throwaway campaign by invite link
   - last: delete the character (its route is needed to clean up a failed build)
3. Network → Export HAR. Chrome's default "sanitized" export is enough.

## Extract

```sh
node scripts/har-routes.mjs capture.har > routes.json
```

`routes.json` lists each mutation in order: method, route, body and response types. It never reads
headers or cookies, and replaces every string value and path id, so it can be posted on #17. Numeric
ids in bodies are kept, because they are the contract. **Do not post or commit the HAR itself**
(`*.har` is gitignored).

## Then

Wrappers and mocked tests are written from `routes.json`, and a human runs one live round-trip
(build, read back, delete) before the tools ship.
