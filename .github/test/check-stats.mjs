// Usage: node check-stats.mjs [--min-hits N] [--min-misses N]
// Fails unless the running sccache server saw at least that many Rust cache hits and misses,
// and had no cache storage errors.
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { storageErrors } from "../../src/lib.mjs";

const { values } = parseArgs({
  options: {
    "min-hits": { type: "string", default: "0" },
    "min-misses": { type: "string", default: "0" },
  },
});

console.log(execFileSync("sccache", ["--show-stats"], { encoding: "utf8" }));
const json = JSON.parse(execFileSync("sccache", ["--show-stats", "--stats-format", "json"], { encoding: "utf8" }));
const hits = json.stats.cache_hits.counts.Rust ?? 0;
const misses = json.stats.cache_misses.counts.Rust ?? 0;
const errors = storageErrors(json);

const failures = [];
if (hits < Number(values["min-hits"])) failures.push(`expected at least ${values["min-hits"]} Rust cache hits, got ${hits}`);
if (misses < Number(values["min-misses"])) failures.push(`expected at least ${values["min-misses"]} Rust cache misses, got ${misses}`);
if (errors > 0) failures.push(`expected no cache storage errors, got ${errors}`);

for (const failure of failures) console.log(`::error::${failure}`);
console.log(`cache location: ${json.cache_location}, hits: ${hits}, misses: ${misses}, errors: ${errors}`);
process.exitCode = failures.length > 0 ? 1 : 0;
