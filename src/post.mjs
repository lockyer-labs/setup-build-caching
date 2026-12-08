import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { getBooleanInput, getState, statsSummary, storageErrors, warning } from "./lib.mjs";

function run() {
  const sccache = getState("sccache");
  if (!sccache) return;

  // If no compilation started a server, the stats calls start a throwaway one. Dropping the
  // storage settings keeps that one on the local disk, so it does not contact the remote cache.
  const env = { ...process.env };
  for (const name of getState("exported").split(",")) delete env[name];
  const sccacheRun = (...args) => execFileSync(sccache, args, { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] });

  try {
    console.log(sccacheRun("--show-stats"));
    const stats = JSON.parse(sccacheRun("--show-stats", "--stats-format", "json"));
    const errors = storageErrors(stats);
    if (errors > 0) {
      warning(`sccache had ${errors} cache storage errors. Set SCCACHE_LOG=debug and SCCACHE_ERROR_LOG to a file to see why.`);
    }
    if (getBooleanInput("summary") && process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, statsSummary(stats));
    }
  } finally {
    try {
      sccacheRun("--stop-server");
    } catch {
      // The server may already have exited.
    }
  }
}

try {
  run();
} catch (error) {
  warning(`Could not report sccache statistics: ${error.message}`);
}
