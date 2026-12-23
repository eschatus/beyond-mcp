// Turn a browser HAR of a D&D Beyond character-builder session into a redacted route table:
// which mutation routes the builder calls, with what body shape, in what order. This is how the
// bodies for issue #17 get recorded (docs/ddb-builder-capture.md).
//
//   node scripts/har-routes.mjs capture.har > routes.json
//
// Offline: it reads the file and prints JSON, nothing else. The output is meant to be pasted into
// a public issue, so it is an allowlist: headers and cookies are never read, every string value
// becomes "<string>", path codes become placeholders, and responses are reduced to types.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const CHAR_HOST = "character-service.dndbeyond.com";
const WWW_HOST = "www.dndbeyond.com";
const MUTATIONS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const MAX_DEPTH = 5;

// www is only of interest for joining a campaign.
function wanted(url) {
  if (url.hostname === CHAR_HOST) return true;
  return url.hostname === WWW_HOST && /campaign/i.test(url.pathname);
}

// Route words are kept; anything carrying a digit (character ids, invite codes) is not, except
// version segments like v5. The segment after "join" is an invite code whatever it looks like.
export function redactPath(pathname) {
  const segs = pathname.split("/");
  return segs.map((s, i) => {
    if (s && segs[i - 1]?.toLowerCase() === "join") return "{code}";
    if (/^v\d+(\.\d+)?$/.test(s) || !/[\d%]/.test(s)) return s;
    return /^\d+$/.test(s) ? "{id}" : "{value}";
  }).join("/");
}

// Object keys are the contract, but a map keyed by id is data: collapse its keys.
const redactKey = (k) => (/^[A-Za-z_][\w-]*$/.test(k) && k.length <= 60 ? k : "{key}");

/** Request bodies: numbers, booleans and null are the ids and flags we need; strings are not. */
export function redactBody(v) {
  if (typeof v === "string") return v === "" ? "" : "<string>";
  if (Array.isArray(v)) return v.map(redactBody);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [redactKey(k), redactBody(x)]));
  return v;
}

/** Responses: types only, first array element only. */
export function shape(v, depth = 0) {
  if (v === null) return "null";
  if (typeof v !== "object") return typeof v;
  if (depth >= MAX_DEPTH) return Array.isArray(v) ? "array" : "object";
  if (Array.isArray(v)) return v.length ? [shape(v[0], depth + 1)] : [];
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [redactKey(k), shape(x, depth + 1)]));
}

function parseJson(text) {
  try { return { ok: true, value: JSON.parse(text) }; } catch { return { ok: false }; }
}

function requestBody(postData) {
  if (!postData || (!postData.text && !postData.params?.length)) return null;
  const json = parseJson(postData.text ?? "");
  if (json.ok) return redactBody(json.value);
  // Forms: field names only, since they carry verification tokens.
  const names = postData.params?.length
    ? postData.params.map((p) => p.name)
    : /urlencoded/i.test(postData.mimeType ?? "") ? [...new URLSearchParams(postData.text).keys()] : null;
  return names ? { form: names.map(redactKey) } : `<unparsed ${String(postData.mimeType ?? "body").split(";")[0]}>`;
}

function responseShape(content) {
  if (!content?.text) return null; // the browser had already dropped the body
  const text = content.encoding === "base64" ? Buffer.from(content.text, "base64").toString("utf8") : content.text;
  const json = parseJson(text);
  return json.ok ? shape(json.value) : "<not JSON>";
}

export function extractRoutes(har) {
  const entries = har?.log?.entries;
  if (!Array.isArray(entries)) throw new Error("not a HAR file: no log.entries array");
  const calls = [];
  const reads = new Set();
  for (const { request, response } of entries) {
    const url = new URL(request.url);
    if (!wanted(url)) continue;
    const query = [...new Set(url.searchParams.keys())].map(redactKey);
    const route = `${url.hostname}${redactPath(url.pathname)}${query.length ? `?${query.join("&")}` : ""}`;
    if (request.method === "GET") { reads.add(route); continue; }
    if (!MUTATIONS.has(request.method)) continue;
    const call = {
      method: request.method, route, status: response.status,
      body: requestBody(request.postData), response: responseShape(response.content),
    };
    // An identical repeat adds nothing; a changed body for the same route does.
    const prev = calls.find((c) => {
      const { times: _times, ...rest } = c;
      return JSON.stringify(rest) === JSON.stringify(call);
    });
    if (prev) prev.times++; else calls.push({ ...call, times: 1 });
  }
  return { mutations: calls, reads: [...reads] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  if (!file) { console.error("usage: node scripts/har-routes.mjs <capture.har>"); process.exit(2); }
  const out = extractRoutes(JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")));
  if (!out.mutations.length) {
    console.error("no builder mutations in this HAR: was it recorded in the character builder, with Preserve log on?");
    process.exit(1);
  }
  console.log(JSON.stringify(out, null, 1));
}
