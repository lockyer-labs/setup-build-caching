// Usage: node build.mjs prepare
//        node build.mjs <label> <results-dir>
// Run from the project's directory, with BENCH_PROJECT naming an entry in projects.json.
// `prepare` runs the project's one-off setup, such as fetching dependencies, so it is not timed.
// Otherwise it builds the project from clean and writes the wall-clock time to
// <results-dir>/<label>.json. Labels starting with `sccache` build through sccache, and also
// record its statistics.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const [label, out] = process.argv.slice(2);
const name = process.env.BENCH_PROJECT;
const projects = JSON.parse(readFileSync(new URL("projects.json", import.meta.url), "utf8"));
const project = projects.find((p) => p.project === name);
if (!project || !label || (label !== "prepare" && !out)) {
  console.error("usage: BENCH_PROJECT=<project> build.mjs prepare | build.mjs <label> <results-dir>");
  process.exit(64);
}

const sccache = label.startsWith("sccache");
const env = { ...process.env };
if (project.cc) env.CC = sccache ? `sccache ${project.cc}` : project.cc;
if (project.cxx) env.CXX = sccache ? `sccache ${project.cxx}` : project.cxx;
if (!sccache) delete env.RUSTC_WRAPPER;
const sh = (command) => execFileSync("bash", ["-euo", "pipefail", "-c", command], { stdio: "inherit", env });

if (label === "prepare") {
  if (project.prepare) sh(project.prepare);
  process.exit(0);
}

sh(project.clean);
if (sccache) sh("sccache --zero-stats");

const start = performance.now();
sh(project.build);
const seconds = (performance.now() - start) / 1000;

const result = { project: name, backend: process.env.BENCH_BACKEND ?? "gha", label, seconds };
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
