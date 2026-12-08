import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  addPath,
  exportVariable,
  getBooleanInput,
  getInput,
  getOptionalBooleanInput,
  normalizeVersion,
  releaseTarget,
  saveState,
  sccacheEnv,
  setFailed,
  setOutput,
  setSecret,
  warning,
} from "./lib.mjs";

async function fetchWithRetry(url, options = {}) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(url, options);
      if (response.ok) return response;
      lastError = new Error(`GET ${url} failed: ${response.status} ${response.statusText}`);
      if (response.status < 500 && response.status !== 429) break;
    } catch (error) {
      lastError = new Error(`GET ${url} failed: ${error.message}`);
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
  }
  throw lastError;
}

async function resolveVersion(version, token) {
  if (version !== "latest") return normalizeVersion(version);
  const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetchWithRetry("https://api.github.com/repos/mozilla/sccache/releases/latest", { headers });
  const release = await response.json();
  return normalizeVersion(release.tag_name);
}

// Git for Windows puts GNU tar on PATH, which reads C:\ paths as remote hosts.
function tarCommand() {
  if (process.platform === "win32") {
    const tar = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
    if (existsSync(tar)) return tar;
  }
  return "tar";
}

async function install(version) {
  const target = releaseTarget(process.platform, process.arch);
  const root = process.env.RUNNER_TOOL_CACHE || process.env.RUNNER_TEMP || tmpdir();
  const dir = path.join(root, "sccache", version, process.arch);
  const binary = path.join(dir, process.platform === "win32" ? "sccache.exe" : "sccache");
  const marker = `${dir}.complete`;
  if (existsSync(marker) && existsSync(binary)) {
    console.log(`Using sccache ${version} from ${dir}`);
    return binary;
  }

  const name = `sccache-v${version}-${target}`;
  const url = `https://github.com/mozilla/sccache/releases/download/v${version}/${name}.tar.gz`;
  console.log(`Downloading ${url}`);
  const [archive, checksum] = await Promise.all([
    fetchWithRetry(url).then(async (r) => Buffer.from(await r.arrayBuffer())),
    fetchWithRetry(`${url}.sha256`).then((r) => r.text()),
  ]);
  const expected = checksum.trim().split(/\s+/)[0].toLowerCase();
  const actual = createHash("sha256").update(archive).digest("hex");
  if (expected !== actual) {
    throw new Error(`Checksum mismatch for ${name}.tar.gz: expected ${expected}, got ${actual}`);
  }

  const archivePath = path.join(process.env.RUNNER_TEMP || tmpdir(), `${name}.tar.gz`);
  writeFileSync(archivePath, archive);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  execFileSync(tarCommand(), ["-xzf", archivePath, "-C", dir, "--strip-components=1"], { stdio: "inherit" });
  rmSync(archivePath, { force: true });
  if (!existsSync(binary)) throw new Error(`${name}.tar.gz did not contain ${path.basename(binary)}`);
  writeFileSync(marker, "");
  return binary;
}

async function run() {
  const inputs = {
    backend: getInput("backend") || "gha",
    readOnly: getBooleanInput("read-only"),
    rustcWrapper: getBooleanInput("rustc-wrapper"),
    cmakeLauncher: getBooleanInput("cmake-launcher"),
    disableIncremental: getBooleanInput("disable-incremental"),
    ghaVersion: getInput("gha-version"),
    s3Bucket: getInput("s3-bucket"),
    s3Region: getInput("s3-region"),
    s3Endpoint: getInput("s3-endpoint"),
    s3KeyPrefix: getInput("s3-key-prefix"),
    s3UseSsl: getOptionalBooleanInput("s3-use-ssl"),
    s3VirtualHostStyle: getBooleanInput("s3-virtual-host-style"),
    s3ServerSideEncryption: getInput("s3-server-side-encryption"),
    s3KmsKeyId: getInput("s3-kms-key-id"),
    s3NoCredentials: getBooleanInput("s3-no-credentials"),
  };
  // Validate the inputs before spending time on the download.
  sccacheEnv({ ...inputs, sccachePath: "sccache" }, process.env);

  const version = await resolveVersion(getInput("version") || "latest", getInput("token"));
  const sccachePath = await install(version);
  addPath(path.dirname(sccachePath), path.delimiter);
  console.log(execFileSync(sccachePath, ["--version"], { encoding: "utf8" }).trim());

  const { backend, vars, secrets, warnings } = sccacheEnv({ ...inputs, sccachePath }, process.env);
  secrets.forEach(setSecret);
  warnings.forEach(warning);
  for (const [name, value] of Object.entries(vars)) {
    exportVariable(name, value);
    console.log(`${name}=${secrets.includes(value) ? "***" : value}`);
  }

  saveState("sccache", sccachePath);
  saveState("exported", Object.keys(vars).join(","));
  setOutput("path", sccachePath);
  setOutput("version", version);
  setOutput("backend", backend);
  console.log(`sccache ${version} is set up with the ${backend} backend`);
}

run().catch((error) => setFailed(error.message));
