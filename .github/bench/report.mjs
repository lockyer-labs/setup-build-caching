// Usage: node report.mjs <results-dir>
// Combines every build.mjs result under <results-dir> into a Markdown table.
// Each job builds once without sccache before building with it, and each sccache build is
// compared with the build without it on the same VM, because runner VMs vary in speed.
// With the workflow's `parallel` input there is only plain-1, from its own VM, and every
// sccache build is compared with that.
import { readdirSync, readFileSync } from "node:fs";

const root = process.argv[2];
if (!root) {
  console.error("usage: report.mjs <results-dir>");
  process.exit(64);
}

const projects = {};
const backends = new Set();
for (const file of readdirSync(root, { recursive: true }).filter((f) => f.endsWith(".json"))) {
  const result = JSON.parse(readFileSync(`${root}/${file}`, "utf8"));
  (projects[result.project] ??= {})[result.label] = result;
  if (result.label.startsWith("sccache")) backends.add(result.backend ?? "gha");
}

const seconds = (result) => (result ? `${result.seconds.toFixed(0)} s` : "–");

function compared(result, baseline) {
  if (!result || !baseline) return seconds(result);
  const ratio = baseline.seconds / result.seconds;
  const change = ratio >= 1 ? `${ratio.toFixed(1)}× faster` : `${(1 / ratio).toFixed(2)}× slower`;
  return `${seconds(result)} (${change})`;
}

function hitRate(result) {
  if (!result || result.hits + result.misses === 0) return "–";
  return `${((result.hits / (result.hits + result.misses)) * 100).toFixed(0)}% of ${result.hits + result.misses}`;
}

const lines = [
  "## sccache benchmark",
  "",
  `Cache backend: ${[...backends].join(", ") || "–"}`,
  "",
  "| Project | Without sccache | sccache, empty cache | sccache, warm cache | Warm cache hits | Not cacheable | Failed uploads |",
  "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
];
for (const [name, r] of Object.entries(projects).sort(([a], [b]) => a.localeCompare(b))) {
  const plain = [r["plain-1"], r["plain-2"]].filter(Boolean);
  const meanPlain = plain.length ? { seconds: plain.reduce((total, p) => total + p.seconds, 0) / plain.length } : undefined;
  lines.push(
    `| ${name} | ${seconds(meanPlain)} | ${compared(r["sccache-cold"], r["plain-1"])} | ${compared(r["sccache-warm"], r["plain-2"] ?? r["plain-1"])} | ${hitRate(r["sccache-warm"])} | ${r["sccache-warm"]?.not_cacheable ?? "–"} | ${r["sccache-cold"]?.errors ?? "–"} |`,
  );
}
lines.push("");
console.log(lines.join("\n"));
