// Live round-trip for the character-building tools (#17): build a level 5 cleric through MCP tools
// alone, read it back, then delete it. It WRITES to the D&D Beyond account, so a human runs it:
//
//   npm run build && node scripts/builder-live-check.mjs [--keep]
//
// with DDB_WRITES=enabled and the cookie already set for the server. It refuses to start otherwise.
// Only touches the character it creates. --keep leaves that character for inspection.
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const NAME = "zz beyond-mcp live check";
const FEAT = { value: "1789092" }; // ids from the capture, so 2014/2024 names can't be ambiguous

export async function runLiveCheck(client, { keep = false, log = console.log } = {}) {
  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args });
    const body = res.content?.[0]?.text ?? "";
    if (res.isError) throw new Error(`${name}: ${body}`);
    log(`ok   ${name}`);
    return JSON.parse(body);
  };
  const check = (ok, what) => { if (!ok) throw new Error(`check failed: ${what}`); log(`ok   ${what}`); };

  if (!(await call("ddb_ping")).capabilities.characterBuilder) throw new Error("this server has no character-building tools: DDB_WRITES is not enabled for it");
  const { id } = await call("ddb_create_character", { name: NAME });
  log(`     character ${id}`);
  const ddbCharId = id;
  let passed = false;
  try {
    await call("ddb_set_character_class", { ddbCharId, class: { value: "2190877" }, level: 5, subclass: { value: "2190892" } });
    await call("ddb_set_character_species", { ddbCharId, species: { value: "1743923279:1751443" } });
    await call("ddb_set_character_background", { ddbCharId, background: { value: "406478" } });
    await call("ddb_set_ability_scores", { ddbCharId, strength: 14, dexterity: 12, constitution: 13, intelligence: 8, wisdom: 15, charisma: 10 });

    // Answer everything required, first unused option each time. Answers can open new choices.
    const used = new Set();
    let state, stale = 0;
    for (let i = 0; ; i++) {
      state = await call("ddb_list_character_choices", { ddbCharId });
      const next = state.choices.find((c) => !c.optional);
      if (!next) {
        // Reads can lag writes and serve the sheet as it was before the build: no choices, parts missing.
        if (!state.missing.length || ++stale > 5) break;
        log(`     stale read? missing ${state.missing.join(", ")}`);
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      if (i >= 60) throw new Error(`still ${state.pendingChoices} choices pending after ${i} answers`);
      const options = Array.isArray(next.options) ? next.options.map((o) => typeof o === "string" ? o : { value: o.value }) : [FEAT];
      const slot = (o) => `${next.from}|${JSON.stringify(o)}`;
      const option = options.find((o) => !used.has(slot(o)));
      if (!option) throw new Error(`no unused option for ${JSON.stringify(next)}`);
      used.add(slot(option));
      log(`     ${next.from}: ${JSON.stringify(option)}`);
      await call("ddb_answer_character_choice", { ddbCharId, choiceId: next.choiceId, option });
    }
    check(state.missing.length === 0, `nothing missing from the build${state.missing.length ? ` (${state.missing.join(", ")})` : ""}`);

    await call("ddb_set_character_spell", { ddbCharId, spell: { value: "2618971" }, action: "add" });
    await call("ddb_set_character_spell", { ddbCharId, spell: { value: "2618900" }, action: "prepare" });
    await call("ddb_add_character_item", { ddbCharId, item: { value: "701257905:6" }, equipped: true });
    const [weapon] = await call("ddb_add_character_item", { ddbCharId, item: { value: "1782728300:12" }, equipped: true, name: "zz renamed" });
    check(weapon.equipped && weapon.name === "zz renamed", "weapon equipped and renamed");

    const sheet = await call("ddb_get_character", { ddbCharId, full: true });
    const { party } = await call("ddb_get_party_snapshot", { characterIds: [ddbCharId] });
    log(`     sheet: ${JSON.stringify(sheet)}`);
    log(`     snapshot: ${JSON.stringify(party)}`);
    check(sheet.name === NAME && sheet.stats.level === 5, "ddb_get_character reads back a level 5 character");
    check(party[0]?.level === 5, "ddb_get_party_snapshot reads back level 5");
    check(party[0].maxHp === sheet.maxHp, "max HP agrees between the two reads");
    passed = true;
  } finally {
    if (keep) log(`     kept character ${id} (${NAME})`);
    else {
      // Never let a cleanup failure hide the real one: report it and name the leftover.
      try { await call("ddb_delete_character", { ddbCharId, name: NAME }); }
      catch (e) {
        log(`FAIL character ${id} was not deleted; remove it by hand. ${e.message}`);
        if (passed) throw e;
      }
    }
  }
  return id;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if ((process.env.DDB_WRITES ?? "").toLowerCase() !== "enabled") {
    console.error("DDB_WRITES is not enabled. This script writes to a D&D Beyond account; see the comment at its top.");
    process.exit(1);
  }
  const client = new Client({ name: "builder-live-check", version: "0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], env: { ...process.env } }));
  try {
    await runLiveCheck(client, { keep: process.argv.includes("--keep") });
    console.log("PASS");
  } catch (e) {
    console.error(`FAIL ${e.message}`);
    process.exitCode = 1;
  } finally { await client.close(); }
}
