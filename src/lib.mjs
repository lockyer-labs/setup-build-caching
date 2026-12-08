import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";

export function getInput(name) {
  return (process.env[`INPUT_${name.toUpperCase()}`] ?? "").trim();
}

export function parseBoolean(name, value) {
  if (["true", "True", "TRUE"].includes(value)) return true;
  if (["false", "False", "FALSE"].includes(value)) return false;
  throw new Error(`Input '${name}' must be true or false, got '${value}'`);
}

export function getBooleanInput(name) {
  return parseBoolean(name, getInput(name));
}

// Returns undefined for an empty input, so sccache's own default applies.
export function getOptionalBooleanInput(name) {
  const value = getInput(name);
  return value === "" ? undefined : parseBoolean(name, value);
}

function appendCommandFile(variable, name, value) {
  const file = process.env[variable];
  if (!file) throw new Error(`${variable} is not set`);
  const delimiter = `ghadelimiter_${randomUUID()}`;
  appendFileSync(file, `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
}

export function exportVariable(name, value) {
  process.env[name] = value;
  appendCommandFile("GITHUB_ENV", name, value);
}

export function setOutput(name, value) {
  appendCommandFile("GITHUB_OUTPUT", name, value);
}

export function saveState(name, value) {
  appendCommandFile("GITHUB_STATE", name, value);
}

export function getState(name) {
  return process.env[`STATE_${name}`] ?? "";
}

export function addPath(dir, delimiter) {
  process.env.PATH = `${dir}${delimiter}${process.env.PATH ?? ""}`;
  appendFileSync(process.env.GITHUB_PATH, `${dir}\n`);
}

function escapeData(value) {
  return String(value).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

export function setSecret(value) {
  console.log(`::add-mask::${escapeData(value)}`);
}

export function warning(message) {
  console.log(`::warning::${escapeData(message)}`);
}

export function setFailed(message) {
  console.log(`::error::${escapeData(message)}`);
  process.exitCode = 1;
}

const TARGETS = {
  "linux-x64": "x86_64-unknown-linux-musl",
  "linux-arm64": "aarch64-unknown-linux-musl",
  "linux-arm": "armv7-unknown-linux-musleabi",
  "linux-ia32": "i686-unknown-linux-musl",
  "linux-riscv64": "riscv64gc-unknown-linux-musl",
  "linux-s390x": "s390x-unknown-linux-musl",
  "linux-loong64": "loongarch64-unknown-linux-musl",
  "darwin-x64": "x86_64-apple-darwin",
  "darwin-arm64": "aarch64-apple-darwin",
  "win32-x64": "x86_64-pc-windows-msvc",
  "win32-arm64": "aarch64-pc-windows-msvc",
};

export function releaseTarget(platform, arch) {
  const target = TARGETS[`${platform}-${arch}`];
  if (!target) throw new Error(`sccache has no release build for ${platform}/${arch}`);
  return target;
}

export function normalizeVersion(version) {
  const match = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(version);
  if (!match) throw new Error(`Invalid sccache version '${version}': expected something like 0.21.0 or latest`);
  return match[1];
}

// Mirrors @actions/cache, which only uses the v2 cache service on github.com and GHE.com.
function isGhes(serverUrl) {
  const host = new URL(serverUrl || "https://github.com").hostname.toLowerCase();
  return !(host === "github.com" || host.endsWith(".ghe.com") || host.endsWith(".localhost"));
}

/**
 * Works out the environment variables that configure sccache for the rest of the job.
 * `inputs` are the parsed action inputs and `env` is the action's own environment.
 * Returns the backend actually used, which falls back to `local` when the GitHub
 * Actions cache service is not available, plus the variables to export.
 */
export function sccacheEnv(inputs, env) {
  const vars = {};
  const secrets = [];
  const warnings = [];
  let backend = inputs.backend;

  switch (backend) {
    case "gha": {
      const token = env.ACTIONS_RUNTIME_TOKEN;
      if (!token || !(env.ACTIONS_RESULTS_URL || env.ACTIONS_CACHE_URL)) {
        warnings.push("The GitHub Actions cache service is not available to this job, so sccache will use the local disk");
        backend = "local";
        break;
      }
      vars.SCCACHE_GHA_ENABLED = "true";
      vars.ACTIONS_RUNTIME_TOKEN = token;
      secrets.push(token);
      if (env.ACTIONS_RESULTS_URL) vars.ACTIONS_RESULTS_URL = env.ACTIONS_RESULTS_URL;
      if (env.ACTIONS_CACHE_URL) vars.ACTIONS_CACHE_URL = env.ACTIONS_CACHE_URL;
      if (env.ACTIONS_CACHE_SERVICE_V2) {
        vars.ACTIONS_CACHE_SERVICE_V2 = env.ACTIONS_CACHE_SERVICE_V2;
      } else if (!isGhes(env.GITHUB_SERVER_URL)) {
        vars.ACTIONS_CACHE_SERVICE_V2 = "on";
      }
      if (inputs.ghaVersion) vars.SCCACHE_GHA_VERSION = inputs.ghaVersion;
      if (inputs.readOnly) vars.SCCACHE_GHA_RW_MODE = "READ_ONLY";
      break;
    }

    case "s3": {
      if (!inputs.s3Bucket) throw new Error("Input 's3-bucket' is required when backend is s3");
      vars.SCCACHE_BUCKET = inputs.s3Bucket;
      const region = inputs.s3Region || env.AWS_REGION || env.AWS_DEFAULT_REGION || (inputs.s3Endpoint ? "auto" : "");
      if (region) vars.SCCACHE_REGION = region;
      if (inputs.s3Endpoint) vars.SCCACHE_ENDPOINT = inputs.s3Endpoint;
      if (inputs.s3KeyPrefix) vars.SCCACHE_S3_KEY_PREFIX = inputs.s3KeyPrefix;
      if (inputs.s3UseSsl !== undefined) vars.SCCACHE_S3_USE_SSL = String(inputs.s3UseSsl);
      if (inputs.s3VirtualHostStyle) vars.SCCACHE_S3_ENABLE_VIRTUAL_HOST_STYLE = "true";
      if (inputs.s3NoCredentials) vars.SCCACHE_S3_NO_CREDENTIALS = "true";
      if (inputs.readOnly) vars.SCCACHE_S3_RW_MODE = "READ_ONLY";

      const sse = inputs.s3ServerSideEncryption;
      if (inputs.s3KmsKeyId) {
        if (sse && sse !== "aws:kms") {
          throw new Error(`Input 's3-kms-key-id' needs s3-server-side-encryption to be aws:kms or empty, got '${sse}'`);
        }
        vars.SCCACHE_S3_SERVER_SIDE_ENCRYPTION_KMS_KEY_ID = inputs.s3KmsKeyId;
      } else if (sse === "aws:kms") {
        vars.SCCACHE_S3_SERVER_SIDE_ENCRYPTION_AWS_KMS = "true";
      } else if (sse === "AES256") {
        vars.SCCACHE_S3_SERVER_SIDE_ENCRYPTION = "true";
      } else if (sse) {
        throw new Error(`Input 's3-server-side-encryption' must be AES256, aws:kms or empty, got '${sse}'`);
      }
      break;
    }

    case "local":
      break;

    default:
      throw new Error(`Invalid backend '${backend}': expected gha, s3 or local`);
  }

  if (inputs.rustcWrapper) vars.RUSTC_WRAPPER = inputs.sccachePath;
  if (inputs.cmakeLauncher) {
    vars.CMAKE_C_COMPILER_LAUNCHER = inputs.sccachePath;
    vars.CMAKE_CXX_COMPILER_LAUNCHER = inputs.sccachePath;
  }
  if (inputs.disableIncremental) vars.CARGO_INCREMENTAL = "0";
  // Keep one server, and so one set of statistics, for the whole job. The post step stops it.
  if (env.SCCACHE_IDLE_TIMEOUT === undefined) vars.SCCACHE_IDLE_TIMEOUT = "0";

  return { backend, vars, secrets, warnings };
}

function sumCounts(group) {
  return Object.values(group?.counts ?? {}).reduce((total, n) => total + n, 0);
}

/** Renders `sccache --show-stats --stats-format json` output as a Markdown job summary. */
export function statsSummary(json) {
  const stats = json.stats;
  const lines = ["## sccache", ""];
  if (!stats || stats.compile_requests === 0) {
    lines.push("sccache was not used by this job.", "");
    return lines.join("\n");
  }

  const hits = sumCounts(stats.cache_hits);
  const misses = sumCounts(stats.cache_misses);
  const rate = hits + misses > 0 ? `${((hits / (hits + misses)) * 100).toFixed(1)}%` : "–";
  lines.push(
    `Cache location: ${json.cache_location}`,
    "",
    "| Language | Hits | Misses |",
    "| --- | ---: | ---: |",
  );
  const languages = new Set([...Object.keys(stats.cache_hits?.counts ?? {}), ...Object.keys(stats.cache_misses?.counts ?? {})]);
  for (const language of [...languages].sort()) {
    lines.push(`| ${language} | ${stats.cache_hits?.counts?.[language] ?? 0} | ${stats.cache_misses?.counts?.[language] ?? 0} |`);
  }
  lines.push(`| **Total** | **${hits}** | **${misses}** |`, "", `Hit rate: **${rate}**`, "");

  const details = [
    ["Compile requests", stats.compile_requests],
    ["Not cacheable", stats.requests_not_cacheable],
    ["Cache errors", sumCounts(stats.cache_errors)],
    ["Cache read errors", stats.cache_read_errors],
    ["Cache write errors", stats.cache_write_errors],
    ["Cache timeouts", stats.cache_timeouts],
    ["Compile failures", stats.compile_fails],
  ].filter(([, value]) => value);
  if (details.length > 0) {
    lines.push("| | |", "| --- | ---: |", ...details.map(([name, value]) => `| ${name} | ${value} |`), "");
  }
  return lines.join("\n");
}

export function storageErrors(json) {
  const stats = json.stats ?? {};
  return sumCounts(stats.cache_errors) + (stats.cache_read_errors ?? 0) + (stats.cache_write_errors ?? 0);
}
