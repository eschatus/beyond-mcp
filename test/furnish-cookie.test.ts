import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dataPath } from "../src/dataDir.js";
import { furnishCookie, parseCookie } from "../scripts/furnish-cookie.js";

const VALUE = "eyJhbGciOiJkaXIi.-abc_123.zz";
const file = () => dataPath("ddb-cobalt.json");
const answer = (status: number, body: unknown) =>
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));

beforeEach(() => rmSync(file(), { force: true }));
afterEach(() => { vi.unstubAllGlobals(); rmSync(file(), { force: true }); });

describe("parseCookie", () => {
  it.each([
    ["the bare value", `\uFEFF ${VALUE}\r\n`],
    ["name=value", `CobaltSession=${VALUE}`],
    ["a Cookie header", `Cookie: a=1; CobaltSession=${VALUE}; b=2`],
    ["a bash cURL", `curl 'https://www.dndbeyond.com/' \\\n  -b 'a=1; CobaltSession=${VALUE}' \\\n  -H 'x: y'`],
    ["a cmd cURL", `curl ^"https://www.dndbeyond.com/^" ^\r\n  -b ^"a=1; CobaltSession=${VALUE}^" ^\r\n`],
  ])("takes %s", (_what, paste) => expect(parseCookie(paste)).toBe(VALUE));

  it("refuses anything else without repeating it", () => {
    expect(() => parseCookie("  ")).toThrow(/nothing was pasted/);
    expect(() => parseCookie("hunter2 is my password")).toThrow(/^(?!.*hunter2).*no CobaltSession/);
  });
});

describe("furnishCookie", () => {
  it("stores a cookie D&D Beyond accepts, in the file the server reads", async () => {
    answer(200, { token: "jwt", ttl: 300 });
    expect(await furnishCookie(VALUE)).toBe(file());
    expect(JSON.parse(readFileSync(file(), "utf-8"))).toMatchObject({ cookie: VALUE });
  });

  it("a refused cookie never replaces the one already there", async () => {
    answer(200, { token: "jwt", ttl: 300 });
    await furnishCookie(VALUE);
    answer(401, {});
    await expect(furnishCookie("x".repeat(30))).rejects.toThrow(/refused/);
    answer(200, { token: null, ttl: 0 });
    await expect(furnishCookie("x".repeat(30))).rejects.toThrow(/not a signed-in session/);
    expect(JSON.parse(readFileSync(file(), "utf-8")).cookie).toBe(VALUE);
    expect(existsSync(`${file()}.${process.pid}.tmp`)).toBe(false);
  });
});
