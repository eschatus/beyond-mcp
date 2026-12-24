// Supply the D&D Beyond cookie by hand, with no gem: the counterpart of roll20-dm-mcp's furnish:token.
//
// A human copies the CobaltSession cookie out of their OWN signed-in browser; this checks that D&D
// Beyond accepts it, then writes the file the server reads. It opens no browser. The cookie is
// HttpOnly, so unlike Roll20's login no Console snippet can fetch it: it has to be copied.
//
//   npm run furnish:cookie                     prompts; the paste is not shown
//   Get-Clipboard | npm run furnish:cookie     from the clipboard (macOS: pbpaste |)
//
// Takes the bare value, "CobaltSession=…", a Cookie header, or a request copied as cURL (pipe that one:
// it has line breaks). Writes <DDB_DATA_DIR>/ddb-cobalt.json, default ./data.
import "dotenv/config"; // First: the data dir must match the one the server reads from .env.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { exchangeForJwt } from "../src/bridge/ddb-rt.js";
import { dataPath } from "../src/dataDir.js";

/** The cookie value in whatever was pasted. Never echoes the paste: it is a login. */
export function parseCookie(paste: string): string {
  const text = paste.replace(/^\uFEFF/, "").trim();
  if (!text) throw new Error("nothing was pasted.");
  const named = text.match(/CobaltSession=([^;\s"'^]+)/)?.[1];
  if (named) return named;
  if (/^[\w.%+/=-]{20,}$/.test(text)) return text;
  throw new Error("that has no CobaltSession cookie in it. Copy the cookie's Value, from DevTools → Application → Cookies → https://www.dndbeyond.com.");
}

/** Check the pasted cookie with D&D Beyond, then store it. A refused cookie leaves any existing file alone. */
export async function furnishCookie(paste: string): Promise<string> {
  const cookie = parseCookie(paste);
  const { token } = await exchangeForJwt(cookie).catch((e: Error & { status?: number }) => {
    throw e.status === 401 || e.status === 403
      ? new Error("D&D Beyond refused that cookie. Sign in again in the browser and copy a fresh one.") : e;
  });
  if (!token) throw new Error("D&D Beyond gave no token for that cookie, so it is not a signed-in session. Sign in and copy a fresh one.");
  const file = dataPath("ddb-cobalt.json"), tmp = `${file}.${process.pid}.tmp`;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(tmp, JSON.stringify({ cookie, harvestedAt: Date.now() }), { encoding: "utf-8", mode: 0o600 });
  renameSync(tmp, file);
  return file;
}

async function readPaste(): Promise<string> {
  if (!process.stdin.isTTY) {
    let s = "";
    for await (const chunk of process.stdin) s += chunk;
    return s;
  }
  console.error(
    "\n1. Sign in at https://www.dndbeyond.com\n" +
    "2. Press F12, then Application (Firefox: Storage) → Cookies → https://www.dndbeyond.com\n" +
    "3. Copy the Value of CobaltSession\n\nPaste it here and press Enter (nothing will show):");
  // Read here, not by the shell, so it stays out of history; muted, so it stays out of scrollback.
  const rl = createInterface({ input: process.stdin, output: new Writable({ write: (_c, _e, done) => done() }), terminal: true });
  const line = await new Promise<string>((resolve) => { rl.once("line", resolve); rl.once("close", () => resolve("")); });
  rl.close();
  return line;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.error(`✓ D&D Beyond accepted it. Wrote ${await furnishCookie(await readPaste())}`);
    console.error("  Don't sign out in that browser: that is likely to end this session too. Closing the tab is fine.");
    if (process.env.DDB_COBALT) console.error("  ⚠ DDB_COBALT is also set and takes precedence over this file. Unset it.");
  } catch (e) {
    console.error(`✗ ${(e as Error).message}`);
    process.exitCode = 1;
  }
}
