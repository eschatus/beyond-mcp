import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const rt = vi.hoisted(() => ({ rtRawFetch: vi.fn(), rtGetRawCharacter: vi.fn() }));
vi.mock("../src/bridge/ddb-rt.js", async (original) => ({ ...await original<object>(), ...rt }));

import { buildServer } from "../src/server.js";
import { setReadBackDelays } from "../src/bridge/ddb-builder.js";
import { fakeCharacterService } from "../src/bridge/ddb-builder.fixtures.js";
// @ts-expect-error plain .mjs script, no types
import { runLiveCheck } from "../scripts/builder-live-check.mjs";

// The script a human runs against the real site, here against the fake: a whole build through the
// MCP tools, so the script and the tool layer are known to work before anyone spends a live run.
let ddb: ReturnType<typeof fakeCharacterService>;
let client: Client;

async function connect(): Promise<void> {
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await buildServer().connect(st);
  client = new Client({ name: "test", version: "0" });
  await client.connect(ct);
}

beforeEach(() => {
  ddb = fakeCharacterService();
  rt.rtRawFetch.mockImplementation(ddb.rtRawFetch);
  rt.rtGetRawCharacter.mockImplementation(ddb.rtGetRawCharacter);
  setReadBackDelays([]);
});
afterEach(async () => { vi.unstubAllEnvs(); await client.close(); });

describe("builder live check (against a fake)", () => {
  it("builds a level 5 character through MCP tools alone, then deletes it", async () => {
    vi.stubEnv("DDB_WRITES", "enabled");
    await connect();
    const lines: string[] = [];
    await runLiveCheck(client, { log: (l: string) => lines.push(l) });
    expect(lines).toContain("ok   ddb_get_party_snapshot reads back level 5");
    expect(ddb.bodies("DELETE character")).toHaveLength(1);
  });

  it("deletes the character even when a step fails, and reports that step", async () => {
    vi.stubEnv("DDB_WRITES", "enabled");
    await connect();
    ddb.failing.add("PUT background");
    await expect(runLiveCheck(client, { log: () => {} })).rejects.toThrow(/ddb_set_character_background/);
    expect(ddb.bodies("DELETE character")).toHaveLength(1);
  });

  it("stops before creating anything when writes are off", async () => {
    vi.stubEnv("DDB_WRITES", "");
    await connect();
    await expect(runLiveCheck(client, { log: () => {} })).rejects.toThrow(/DDB_WRITES/);
    expect(ddb.calls).toEqual([]);
  });
});
