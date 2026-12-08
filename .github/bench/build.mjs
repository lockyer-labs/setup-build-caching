// Usage: node build.mjs <label> <results-dir>, from the project's directory.
// Builds the project from clean and writes the wall-clock time, plus sccache's statistics when
// RUSTC_WRAPPER is set, to <results-dir>/<label>.json.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const [label, out] = process.argv.slice(2);
if (!label || !out) {
  console.error("usage: build.mjs <label> <results-dir>");
  process.exit(64);
}
const sccache = Boolean(process.env.RUSTC_WRAPPER);
const run = (command, args) => execFileSync(command, args, { stdio: "inherit" });

run("cargo", ["clean", "--quiet"]);
if (sccache) run("sccache", ["--zero-stats"]);

const start = performance.now();
run("cargo", ["build", "--locked"]);
const seconds = (performance.now() - start) / 1000;

const result = { project: process.env.BENCH_PROJECT ?? path.basename(process.cwd()), label, seconds };
if (sccache) {
  const { stats } = JSON.parse(execFileSync("sccache", ["--show-stats", "--stats-format", "json"], { encoding: "utf8" }));
  const sum = (group) => Object.values(group?.counts ?? {}).reduce((total, n) => total + n, 0);
  result.hits = sum(stats.cache_hits);
  result.misses = sum(stats.cache_misses);
  result.not_cacheable = stats.requests_not_cacheable;
  result.errors = sum(stats.cache_errors) + stats.cache_read_errors + stats.cache_write_errors;
}

mkdirSync(out, { recursive: true });
writeFileSync(path.join(out, `${label}.json`), `${JSON.stringify(result, null, 2)}\n`);
console.log(result);
