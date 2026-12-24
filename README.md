# beyond-mcp

A read-first **D&D Beyond MCP server**: character sheets, monster statblocks, campaign
rosters, a precomputed party combat snapshot, a live game-log dice feed, and opt-in sheet
writes. Browserless, VTT-agnostic, MIT.

It is a **primitive**, not an assistant. It has no LLM inside it, knows nothing about
Roll20 or Foundry, and never opens a browser. Point any MCP client at it — Claude Code, an
agent framework, your own harness — and it answers D&D Beyond questions with D&D Beyond's
own numbers.

```
                            ┌─ character sheets  (character-service v5)
                            ├─ monsters          (monster-service v1)
MCP client ──▶ beyond-mcp ──┼─ party snapshot    (SCDS, batched)
 (stdio or HTTP)   │        └─ live dice rolls   (game-log WebSocket)
                   └─ auth: CobaltSession cookie ─▶ 300s JWT
```

> Formerly `ddb-mcp`; renamed before going public to avoid a collision with the unrelated
> [ddb-mcp/ddb-mcp](https://github.com/ddb-mcp/ddb-mcp). Tool names (`ddb_*`), env vars
> (`DDB_*`) and the `ddb-cobalt.json` filename were deliberately left unchanged.

## Three stances that shape everything else

**It consumes a session cookie; it never harvests one.** Cookie capture is interactive — it
needs a logged-in browser and a human when that fails — so it belongs in whatever app has a
user in front of it. This server takes the cookie from `DDB_COBALT` or a file on disk and
fails loudly when it is missing or expired. There is no Playwright dependency, no silent
fallback, and no credential-capture surface here at all — which is what made publishing it
reasonable.

**It knows nothing about any VTT.** The roll pump *buffers* raw game-log messages; posting
one into Roll20 chat or a Foundry board is the caller's job. Helpers stay neutral
(`summarizeRoll`). Consumers put an adapter in front of this server rather than asking it to
be generic — a half-generic server is a leaky shared kernel, where one VTT's idioms escape
into something labelled neutral and the next backend inherits them.

**Reads are always on; writes are opt-in and are primitives.** The mutation tools
register **only** when the deployment sets `DDB_WRITES=enabled`, so a default install and
any prep-time use stay read-only. When enabled they effect exactly the change asked on
whatever character id they are given, with no policy about who owns the sheet — the caller
owns intent. D&D Beyond PC HP already has two writers the table can see (Beyond20 and the
player), so a write here races them, last-writer-wins. That makes them deliberate acts, not
an automation loop.

## Quick start

```sh
npm install
npm run build

export DDB_COBALT='<your CobaltSession cookie value>'
npm start            # stdio MCP server
# or
npm run serve        # HTTP MCP on :39210/mcp, rolls SSE on /events
```

Claude Code (`.mcp.json`):

```json
{
  "mcpServers": {
    "beyond": {
      "command": "node",
      "args": ["/path/to/beyond-mcp/dist/index.js"],
      "env": { "DDB_COBALT": "...", "DDB_CAMPAIGN_ID": "1234567" }
    }
  }
}
```

Call `ddb_ping` first — it reports the version and which capabilities this instance exposes.

## Tools

### Handshake

| Tool | Returns |
|---|---|
| `ddb_ping` | `{pong, server, version, capabilities: {writes, rollPump, partySnapshot, characterBuilder, …}}`. Assert `version` meets your minimum (semver) before relying on newer tools. Fields are **additive-only** — never removed or repurposed — so an older consumer's parse never breaks. |

### Reads (always registered)

| Tool | Does |
|---|---|
| `ddb_get_character` | Character sheet by numeric id. Default: compact HP / AC / temp HP / passive Perception / conditions. `full:true` adds the parsed stat sheet — ability scores and mods, saves, skills, initiative, speed. |
| `ddb_get_party_snapshot` | **The authoritative combat read.** One batched call to D&D Beyond's SCDS service returns the site's own *precomputed* AC, max/current/temp HP, named conditions, death saves, initiative, passives and level for a whole party. `full:true` adds resolved attacks (to-hit + damage dice), casting info, abilities, skills, senses, resistances/immunities. Pass `characterIds`, or a `campaignId` to snapshot its whole roster. |
| `ddb_get_monster` | Monster by name or numeric id, the account's private homebrew included. Default: compact HP / AC / CR and `saves`, the final saving-throw bonus for all six abilities (proficiency included). `full:true` returns the whole statblock — ability scores, speed, senses, skills, languages, save proficiencies, traits/actions/reactions, resistances/immunities, art URL. A name lookup prefers an exact case-insensitive match over the ranked search results. |
| `ddb_get_character_actions` | What a character can do: `attacks` with computed to-hit and damage, and `actions` with their activation type. `full:true` adds saves, ranges and description text. |
| `ddb_get_character_features` | Class features (at the character's current level), feats and racial traits, with source. `full:true` adds the description text. |
| `ddb_lookup_spell` | A spell's full text by name. Searches the party's sheets first, so `onSheets` says who has it, then the whole compendium if nobody has that exact spell (`compendiumSearched: true`). |
| `ddb_lookup` | The text of a feat, item, class or subclass feature, species trait or rule by name ("what does Sentinel do", "how does Grappled work"). Covers the whole compendium the account can see, with the edition of each entry. Narrow a shared name with `kind` or `from`. Lists are kept in memory for 6 hours, never on disk. |
| `ddb_list_campaigns` | Every campaign the account is in, as DM or player, with ids and player counts. |
| `ddb_list_campaign_characters` | `{id, name}` roster for a campaign. |
| `ddb_list_homebrew` | The account's own homebrew creations. |
| `ddb_list_character_choices` | Builder choices a character still has to make, with their options, what the build is missing, and inventory item ids. `all:true` adds the answered ones. |

#### Which character read to use

Prefer `ddb_get_party_snapshot` for anything the table acts on: one call covers the whole party
with D&D Beyond's own computed numbers. The raw v5 character sheet carries no computed AC, so
`ddb_get_character` takes `armorClass` from the same service. If that service can't answer,
`armorClass` is `null` and `armorClassError` says why; the rest of the sheet still comes back.

### Roll pump (always registered)

Subscribes browserless to a campaign's game-log WebSocket and captures **fulfilled** dice
rolls. Built for the orphaned-character case: a player rolls on D&D Beyond with no Beyond20
bridge, so their rolls never reach the table.

| Tool | Does |
|---|---|
| `start_ddb_roll_pump` | Arm the pump on a campaign, table-wide or for named characters. Skips rolls Beyond20 already bridged (`data.__b20Override__`) unless `includeBeyond20:true`, so what you drain is exactly the gap Beyond20 left — safe to arm without double-posting downstream. |
| `ddb_poll_rolls` | Cursor drain: each roll's `seq`, a one-line summary and the raw game-log message, plus `cursor`, `missed`, and `pump: {state, failures, lastError}`. The shape is the same when no pump is running (`state: "stopped"`). |
| `stop_ddb_roll_pump` | Disconnect. Buffered rolls stay drainable until the next start. |
| `ddb_roll_pump_status` | `CONNECTED` vs `RETRYING (n consecutive failures)`, capture count, uptime, last error. A climbing failure count usually means an expired cookie. |

Three details that matter to consumers:

- **`pump.state` is lowercase** in the JSON reply (`idle`, `connecting`, `connected`, `retrying`,
  `stopped`). Uppercase appears only in the prose from `ddb_roll_pump_status`. Before v0.7.0 a poll
  with no pump running answered in prose (`Roll pump: not running …`); re-arm on
  `state: "stopped"` instead.
- **Rolls carry D&D Beyond's actual dice values. Mirror them; never re-roll.** Re-rolling
  turns a player's crit into some other number on the board.
- **The buffer is deliberately shallow** — 10 rolls, then oldest-evicts. These are live
  table events, and a consumer returning from a long stall must not flood chat with stale
  rolls. `ddb_poll_rolls` reports `missed` rather than silently skipping them.

### Writes (only when `DDB_WRITES=enabled`)

| Tool | Does |
|---|---|
| `ddb_set_hp` | Set current and/or temp HP by absolute value — current clamped to `[0, max]`, omitted fields left alone. For "take 5 damage", read first, subtract, then set. |
| `ddb_apply_condition` | Apply a 5e condition by name (exhaustion takes `level` 1–6). |
| `ddb_remove_condition` | Remove one by name. |
| `ddb_create_homebrew_{type}` | Create a private homebrew creation. `{type}` is `monster`, `spell`, `magic_item`, `feat`, `background`, `species` or `subclass`. |
| `ddb_update_homebrew_{type}` | Update one of the account's own creations by id; omitted fields keep their value. |
| `ddb_delete_homebrew_{type}` | Delete one by id. A soft delete: it stays listed as Deleted in My Creations. |

| `ddb_create_character` | Create a character and return its id. If a later step fails, the error gives the id so it isn't created twice. |
| `ddb_set_character_class` | Add a class or change its level, optionally with a subclass. |
| `ddb_remove_character_class` | Remove a class with its levels and choices. |
| `ddb_set_character_species` / `ddb_set_character_background` | Set the species or background. |
| `ddb_set_ability_scores` | Set all six base scores. Background and feat increases are choices, added on top. |
| `ddb_answer_character_choice` | Answer a choice from `ddb_list_character_choices` (skill, feat, subclass, mastery, language, ability increase, …). |
| `ddb_set_character_spell` | Add, prepare or unprepare a class spell. |
| `ddb_add_character_item` / `ddb_update_character_item` / `ddb_remove_character_item` | Add, equip, rename and remove inventory items. |
| `ddb_delete_character` | Permanently delete a character. Needs its exact current name. |

To build a character: create it, set class, species, background and ability scores, then list and
answer choices until `pendingChoices` is 0, and add spells and gear. Names must match exactly; where one
repeats (2014 and 2024 versions), the error lists the ids to pass as `{value: "<id>"}`. Each write is
read back and fails if the sheet differs. There is no tool for joining a campaign.

A write route's body is seen live before its tool ships: either POST an empty body, where the `400`
names the required fields, or record the site making the call. No wrapper is added for an unverified
route.

## Auth

One credential: the long-lived D&D Beyond **`CobaltSession`** cookie, exchanged at
`auth-service/v1/cobalt-token` for a JWT with a 300-second TTL, refreshed with a margin so
no call races its expiry. The same JWT authenticates the game-log WebSocket (as `?stt=`).

Resolution order is `DDB_COBALT`, then `<data dir>/ddb-cobalt.json`. When the cookie is
absent, malformed or rejected, every read fails with a `CobaltUnavailableError` naming the
file it looked in and how to refresh it. The server never retries a cookie that was just
rejected, and never falls back to a browser.

### Getting the cookie

There is no harvester in this repo. Any app with a user in front of it can write the file;
otherwise copy the cookie by hand, which takes a minute. In a checkout, `npm run furnish:cookie` does
steps 4 and 5 for you: paste the value (it is not shown), and once D&D Beyond accepts it the script
writes `<DDB_DATA_DIR>/ddb-cobalt.json`.

1. Log in at `www.dndbeyond.com` with **"remember me"** ticked — that is the long-lived
   cookie.
2. Open DevTools → **Application** (Chrome/Edge) or **Storage** (Firefox) → **Cookies** →
   `https://www.dndbeyond.com`, and copy the **value** of `CobaltSession` (without the
   `CobaltSession=` prefix). It is `HttpOnly`, so `document.cookie` will not show it.
3. Close the tab rather than logging out; logging out is likely to revoke the session.

4. Check it before wiring anything up — a working cookie exchanges for a JWT:

```sh
curl -s -X POST https://auth-service.dndbeyond.com/v1/cobalt-token \
  -H "Cookie: CobaltSession=<value>" -H "Content-Type: application/json" -d '{}'
# → {"token":"eyJ…","ttl":300}
```

5. Then supply it one of two ways:

- **`DDB_COBALT`** in the MCP client's `env` block (see Quick start). Simplest; changing it
  means restarting the server.
- **`<DDB_DATA_DIR>/ddb-cobalt.json`** containing `{"cookie": "<value>"}` (a `harvestedAt`
  epoch-ms field is conventional but unread). Better for rotation: when a cookie is
  rejected the server re-reads the file and picks up a different value without a restart.
  Set `DDB_DATA_DIR` to an **absolute** path — the default `./data` resolves against the
  working directory, which MCP clients choose for you. The same goes for `.env`, which is
  loaded from the working directory, not from beside the server, so prefer the client's
  `env` block.

When it eventually expires, reads start failing with `CobaltUnavailableError` (and
`ddb_roll_pump_status` shows climbing failures) — copy a fresh value and overwrite the file.
Call `ddb_list_campaigns` to confirm; `ddb_ping` does not exercise the cookie.

Full protocol notes — the auth chain, every endpoint, the monster-service id→name mapping,
the game-log message shape, and Beyond20's `__b20Override__` semantics — are in
[docs/ddb-browserless-protocol.md](docs/ddb-browserless-protocol.md) and
[docs/ddb-gamelog-pump.md](docs/ddb-gamelog-pump.md).

## Config

| Env | Meaning |
|---|---|
| `DDB_COBALT` | CobaltSession cookie value. Takes precedence over the data file. |
| `DDB_DATA_DIR` | Directory holding `ddb-cobalt.json` and the monster-config cache. Point it at whatever directory your harvester writes to, so one credential is shared rather than two that expire independently. Default `./data` (working-directory-relative — use an absolute path). |
| `DDB_CAMPAIGN_ID` | Default campaign for `ddb_list_campaign_characters`, `ddb_get_party_snapshot` and `start_ddb_roll_pump`. |
| `DDB_WRITES` | `enabled` registers the write tools. Anything else, or unset, means reads only. |
| `DDB_HTTP_PORT` / `DDB_HTTP_HOST` | HTTP entry only. Default `39210` / `127.0.0.1`. |
| `DDB_MCP_TOKEN` | HTTP bearer token. Auto-generated into `.env` on first run if unset. |

See [.env.example](.env.example).

## HTTP transport

`npm run serve` runs a long-lived process that several clients can share: each `initialize`
mints its own session and `McpServer` instance, but tool state — the pump and the roll
buffer — is a module-level singleton **by design**, so one process owns the one game-log
WebSocket.

- `POST /mcp` — streamable HTTP MCP. Bearer-authed, with DNS-rebinding protection on and
  `Host`/`Origin` allowlisted to the configured host, so a malicious page cannot rebind a
  visitor's browser onto the local port.
- `GET /events` — SSE stream of captured rolls (`event: roll`), the push alternative to
  polling `ddb_poll_rolls`. Same bearer, 30-second keepalives.

The token check is constant-time. The server binds to `127.0.0.1` by default; expose it
beyond localhost only behind something you trust.

## Architecture

```
src/tools/ddb.ts        lookup tools ──▶ src/bridge/dndbeyond.ts   domain mapping (parseStats,
src/tools/ddbPump.ts    pump tools        │                         mapRawMonster, HP math)
src/tools/ddbWrite.ts   opt-in writes     │  src/bridge/ddb-scds.ts  batched party snapshot
src/tools/meta.ts       ddb_ping          ▼
     │                  src/bridge/ddb-rt.ts    auth (cobalt→JWT, ttl 300s) + raw fetches
     ▼                                    ▲     + 7-day damageAdjustments overlay cache
src/bridge/roll-buffer.ts  cursor ring    │
src/bridge/ddb-gamelog.ts  WS pump ───────┘
src/bridge/ddb-monster-tables.ts                baked id→name tables (CR, alignment, …)
```

Entry points are `index.ts` (stdio) and `index-http.ts` (HTTP); both build the same server
via `server.ts`. Raw D&D Beyond payloads stay `any` at the transport boundary — typed shapes
begin at the domain mappers in `dndbeyond.ts`.

The monster lookup tables (CR, alignment, size, movement, condition ids) are **baked in**,
because they do not change. The one that does — `damageAdjustments`, which accretes new ids
as D&D Beyond adds content — is fetched into a 7-day cache and overlaid on the baked table,
with the baked table as the offline fallback.

Reconnect backoff resets only on a **proven-healthy** connection: a frame received, or an
open socket surviving 15 seconds. Never on `open` alone — that lets a socket which opens and
immediately dies reset the backoff and hammer the server forever. The behaviour is pinned by
a test; preserve it if you touch the pump.

## Versioning is a consumer contract

`ddb_ping` and MCP `serverInfo` both announce `src/version.ts`'s `VERSION`. Consumers pin a
tag and **floor** the version against their own minimum, so a newer server is fine and only
an older one is a problem.

The handshake exists because a paired-constant version lock cannot catch the failure it is
for. `npm install` against a changed git ref does not re-resolve: the lockfile keeps the old
SHA and `node_modules` silently serves the old build, so a stale tree and a stale constant
agree and pass green. **A lock reports what was *fetched*; the handshake reports what is
*answering*.**

Releases are tagged `vX.Y.Z`, so consumers pin `github:eschatus/beyond-mcp#v0.4.1` rather
than a bare SHA. Adding a tool is a minor bump; `VERSION` and `package.json` move together.

## Where it came from

Extracted from [roll20-dm-mcp](https://github.com/eschatus/roll20-dm-mcp) in August 2026,
per that repo's issue #171. That server's competency is the Roll20 Mod relay; the D&D Beyond
bridge rode along inside it as a second reverse-engineered protocol with its own auth,
transport and failure modes. One repo, one protocol — so the bridge got its own, and
roll20-dm-mcp v2.0.0 dropped its `ddb_*` tools entirely. This is now the only home for these
reads.

Tool names and default output shapes are **pinned** to what roll20-dm-mcp served, so callers
migrated by pointing at this server. The `full` flags are additive; omit them and the
payloads are byte-compatible with the originals. Extend additively — never reshape a
default.

From 1.0, versions follow semver on that contract: removing or renaming a tool, or changing what a
default output means, is a major version; a new tool or field is a minor one. D&D Beyond's own
services are undocumented and can change under any version.

## Known gaps

- Class options (fighting styles, invocations, …) are not in `ddb_lookup`; a character's own picks are
  in `ddb_get_character_features`.
- A homebrew spell given only to a subclass is found only if it is on a party member's sheet.
- Rules lookup covers the 2024 glossary and D&D Beyond's own rule tables, not sourcebook chapters.
- There is no tool for joining a campaign.

## Development

```sh
npm test                                        # vitest run
npx vitest run src/bridge/ddb-gamelog.test.ts   # one file
npm run lint
npm run dev                                     # stdio, tsx watch
npm run serve:watch                             # HTTP, tsx watch
```

Node 20+, TypeScript strict, NodeNext ESM (imports end in `.js`). Tests sit next to the code
as `src/**/*.test.ts` with mocked transports — **no live D&D Beyond calls in CI** — and
`test/setup.ts` isolates `DDB_DATA_DIR` per worker.

## Licence

MIT. See [LICENSE](LICENSE).

Not affiliated with, endorsed by, or connected to D&D Beyond, Wizards of the Coast or
Fandom. This server speaks to D&D Beyond's own web endpoints using your own account's
credential, on your behalf — respect their terms of service and your account's standing.
