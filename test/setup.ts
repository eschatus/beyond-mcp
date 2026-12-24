// Vitest global setup — runs before each test file's imports.
import * as fs from "fs";
import * as path from "path";

// Vitest runs test files across parallel worker processes. Give each worker its own
// data dir (keyed by pid) so file-based caches never collide across workers. A
// DDB_DATA_DIR from the shell is deliberately ignored: the cookie tests write and delete
// ddb-cobalt.json, and pointed at the real directory they destroy the harvested cookie.
const dataDir = path.resolve(".tmp-test-data", `w${process.pid}`);
process.env.DDB_DATA_DIR = dataDir;
fs.mkdirSync(dataDir, { recursive: true });
