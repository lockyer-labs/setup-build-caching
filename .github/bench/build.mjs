// Usage: node build.mjs prepare
//        node build.mjs <label> <results-dir>
// Run from the project's directory, with BENCH_PROJECT naming an entry in projects.json and
// BENCH_ENGINE set to sccache (the default) or kache.
// `prepare` runs the project's one-off setup, such as fetching dependencies, so it is not timed.
// Otherwise it builds the project from clean and writes the wall-clock time to
// <results-dir>/<label>.json. Labels starting with `cached` build through the engine, and also
// record its statistics.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const [label, out] = process.argv.slice(2);
const name = process.env.BENCH_PROJECT;
const engine = process.env.BENCH_ENGINE || "sccache";
const projects = JSON.parse(readFileSync(new URL("projects.json", import.meta.url), "utf8"));
const project = projects.find((p) => p.project === name);
if (!project || !label || (label !== "prepare" && !out) || !["sccache", "kache"].includes(engine)) {
  console.error("usage: BENCH_PROJECT=<project> [BENCH_ENGINE=sccache|kache] build.mjs prepare | build.mjs <label> <results-dir>");
  process.exit(64);
}

const cached = label.startsWith("cached");
const env = { ...process.env };
if (project.cc) env.CC = cached ? `${engine} ${project.cc}` : project.cc;
if (project.cxx) env.CXX = cached ? `${engine} ${project.cxx}` : project.cxx;
if (!cached) delete env.RUSTC_WRAPPER;
const sh = (command) => execFileSync("bash", ["-euo", "pipefail", "-c", command], { stdio: "inherit", env });

if (label === "prepare") {
  if (project.prepare) sh(project.prepare);
  process.exit(0);
}

sh(project.clean);
if (cached && engine === "sccache") sh("sccache --zero-stats");
// kache only uploads to a remote from pushes to protected branches, and its daemon decides when
// it starts, which kache-action does during setup. Restart it as if this were such a push, so
// a manually started benchmark can fill the cache. Read-only builds keep KACHE_REMOTE_READONLY.
if (cached && engine === "kache" && label !== "cached-warm") {
  Object.assign(env, { GITHUB_EVENT_NAME: "push", GITHUB_REF_TYPE: "branch", GITHUB_REF_PROTECTED: "true" });
  sh("kache daemon restart");
}

const start = performance.now();
sh(project.build);
const seconds = (performance.now() - start) / 1000;

const result = { project: name, engine, backend: process.env.BENCH_BACKEND ?? "gha", label, seconds };
if (cached && engine === "sccache") {
  const { stats } = JSON.parse(execFileSync("sccache", ["--show-stats", "--stats-format", "json"], { encoding: "utf8" }));
  const sum = (group) => Object.values(group?.counts ?? {}).reduce((total, n) => total + n, 0);
  result.hits = sum(stats.cache_hits);
  result.misses = sum(stats.cache_misses);
  result.not_cacheable = stats.requests_not_cacheable;
  result.errors = sum(stats.cache_errors) + stats.cache_read_errors + stats.cache_write_errors;
}
if (cached && engine === "kache") {
  sh("kache stats --last-build");
  const json = JSON.parse(execFileSync("kache", ["stats", "--last-build", "--json"], { encoding: "utf8", env, maxBuffer: 512 * 1024 * 1024 }));
  const findSummary = (value) => {
    if (!value || typeof value !== "object") return undefined;
    if (value.summary && "local_hits" in value.summary) return value.summary;
    for (const child of Object.values(value)) {
      const found = findSummary(child);
      if (found) return found;
    }
    return undefined;
  };
  const summary = findSummary(json);
  if (!summary) throw new Error("kache stats --last-build --json had no build report summary");
  result.hits = summary.local_hits + summary.prefetch_hits + summary.remote_hits;
  result.misses = summary.misses;
  result.not_cacheable = summary.passthroughs;
  result.errors = summary.errors + summary.store_failures;
}

mkdirSync(out, { recursive: true });
writeFileSync(path.join(out, `${label}.json`), `${JSON.stringify(result, null, 2)}\n`);
console.log(result);
