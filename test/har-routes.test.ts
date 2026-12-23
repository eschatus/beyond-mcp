import { describe, it, expect } from "vitest";
// @ts-expect-error plain .mjs script, no types
import { extractRoutes, redactPath } from "../scripts/har-routes.mjs";

const CHAR = "https://character-service.dndbeyond.com/character/v5";
const entry = (method: string, url: string, body?: unknown, extra: Record<string, unknown> = {}) => ({
  request: {
    method, url,
    headers: [{ name: "Authorization", value: "Bearer SECRET" }],
    cookies: [{ name: "CobaltSession", value: "SECRET" }],
    ...(body === undefined ? {} : { postData: { mimeType: "application/json", text: JSON.stringify(body) } }),
    ...extra,
  },
  response: { status: 200, content: { text: JSON.stringify({ success: true, data: { id: 9, name: "SECRET" } }) } },
});
const run = (...entries: unknown[]) => extractRoutes({ log: { entries } });

describe("har-routes", () => {
  it("records method, route, body ids and response types, in order", () => {
    const out = run(
      entry("PUT", `${CHAR}/some/route`, { characterId: 5, flag: true, note: "SECRET", list: [1, "SECRET"] }),
      entry("GET", `${CHAR}/game-data/spells?classId=1&classLevel=SECRET`),
    );
    expect(out.mutations).toEqual([{
      method: "PUT", route: "character-service.dndbeyond.com/character/v5/some/route", status: 200, times: 1,
      body: { characterId: 5, flag: true, note: "<string>", list: [1, "<string>"] },
      response: { success: "boolean", data: { id: "number", name: "string" } },
    }]);
    expect(out.reads).toEqual(["character-service.dndbeyond.com/character/v5/game-data/spells?classId&classLevel"]);
  });

  it("never emits credentials, strings, invite codes or other hosts", () => {
    const form = { postData: { mimeType: "application/x-www-form-urlencoded", text: "__RequestVerificationToken=SECRET&characterId=5" } };
    const out = run(
      entry("POST", "https://auth-service.dndbeyond.com/v1/cobalt-token", { token: "SECRET" }),
      entry("POST", "https://www.dndbeyond.com/campaigns/join/SECRET?t=SECRET", undefined, form),
      entry("POST", "https://www.dndbeyond.com/profile/SECRET", { a: "SECRET" }),
      entry("PUT", `${CHAR}/x`, { "SECRET key 1": 1 }),
    );
    expect(JSON.stringify(out)).not.toContain("SECRET");
    expect(out.mutations.map((m: { route: string }) => m.route)).toEqual([
      "www.dndbeyond.com/campaigns/join/{code}?t", "character-service.dndbeyond.com/character/v5/x",
    ]);
    expect(out.mutations[0].body).toEqual({ form: ["__RequestVerificationToken", "characterId"] });
  });

  it("collapses exact repeats but keeps a changed body", () => {
    const out = run(entry("PUT", `${CHAR}/x`, { a: 1 }), entry("PUT", `${CHAR}/x`, { a: 1 }), entry("PUT", `${CHAR}/x`, { a: 2 }));
    expect(out.mutations.map((m: { times: number }) => m.times)).toEqual([2, 1]);
  });

  it("redacts ids in paths but keeps versions, and rejects a non-HAR", () => {
    expect(redactPath("/character/v5/character/170229415/ab12")).toBe("/character/v5/character/{id}/{value}");
    expect(() => extractRoutes({})).toThrow(/not a HAR/);
  });
});
