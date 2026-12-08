import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { normalizeVersion, releaseTarget, sccacheEnv, statsSummary, storageErrors } from "../../src/lib.mjs";

const defaults = {
  backend: "gha",
  readOnly: false,
  rustcWrapper: true,
  cmakeLauncher: false,
  disableIncremental: true,
  ghaVersion: "",
  s3Bucket: "",
  s3Region: "",
  s3Endpoint: "",
  s3KeyPrefix: "",
  s3UseSsl: undefined,
  s3VirtualHostStyle: false,
  s3ServerSideEncryption: "",
  s3KmsKeyId: "",
  s3NoCredentials: false,
  sccachePath: "/opt/sccache/sccache",
};

const ghaEnv = {
  ACTIONS_RUNTIME_TOKEN: "token",
  ACTIONS_RESULTS_URL: "https://results.example/",
  GITHUB_SERVER_URL: "https://github.com",
};

describe("sccacheEnv", () => {
  test("gha passes the cache service credentials through", () => {
    const { backend, vars, secrets, warnings } = sccacheEnv(defaults, ghaEnv);
    assert.equal(backend, "gha");
    assert.deepEqual(vars, {
      SCCACHE_GHA_ENABLED: "true",
      ACTIONS_RUNTIME_TOKEN: "token",
      ACTIONS_RESULTS_URL: "https://results.example/",
      ACTIONS_CACHE_SERVICE_V2: "on",
      RUSTC_WRAPPER: "/opt/sccache/sccache",
      CARGO_INCREMENTAL: "0",
      SCCACHE_IDLE_TIMEOUT: "0",
    });
    assert.deepEqual(secrets, ["token"]);
    assert.deepEqual(warnings, []);
  });

  test("gha sets the version and read-only mode", () => {
    const { vars } = sccacheEnv({ ...defaults, ghaVersion: "v2", readOnly: true }, ghaEnv);
    assert.equal(vars.SCCACHE_GHA_VERSION, "v2");
    assert.equal(vars.SCCACHE_GHA_RW_MODE, "READ_ONLY");
  });

  test("gha does not force the v2 cache service on GHES", () => {
    const env = { ACTIONS_RUNTIME_TOKEN: "token", ACTIONS_CACHE_URL: "https://cache.example/", GITHUB_SERVER_URL: "https://git.example.com" };
    const { vars } = sccacheEnv(defaults, env);
    assert.equal(vars.ACTIONS_CACHE_URL, "https://cache.example/");
    assert.equal(vars.ACTIONS_CACHE_SERVICE_V2, undefined);
  });

  test("gha falls back to local without a runtime token", () => {
    const { backend, vars, warnings } = sccacheEnv(defaults, { GITHUB_SERVER_URL: "https://github.com" });
    assert.equal(backend, "local");
    assert.equal(vars.SCCACHE_GHA_ENABLED, undefined);
    assert.equal(warnings.length, 1);
  });

  test("s3 requires a bucket", () => {
    assert.throws(() => sccacheEnv({ ...defaults, backend: "s3" }, {}), /s3-bucket/);
  });

  test("s3 maps every input", () => {
    const { vars } = sccacheEnv(
      {
        ...defaults,
        backend: "s3",
        readOnly: true,
        s3Bucket: "bucket",
        s3Region: "eu-west-1",
        s3Endpoint: "https://s3.example",
        s3KeyPrefix: "ci/",
        s3UseSsl: false,
        s3VirtualHostStyle: true,
        s3NoCredentials: true,
        s3ServerSideEncryption: "AES256",
      },
      {},
    );
    assert.deepEqual(vars, {
      SCCACHE_BUCKET: "bucket",
      SCCACHE_REGION: "eu-west-1",
      SCCACHE_ENDPOINT: "https://s3.example",
      SCCACHE_S3_KEY_PREFIX: "ci/",
      SCCACHE_S3_USE_SSL: "false",
      SCCACHE_S3_ENABLE_VIRTUAL_HOST_STYLE: "true",
      SCCACHE_S3_NO_CREDENTIALS: "true",
      SCCACHE_S3_RW_MODE: "READ_ONLY",
      SCCACHE_S3_SERVER_SIDE_ENCRYPTION: "true",
      RUSTC_WRAPPER: "/opt/sccache/sccache",
      CARGO_INCREMENTAL: "0",
      SCCACHE_IDLE_TIMEOUT: "0",
    });
  });

  test("s3 region falls back to AWS_REGION, then to auto with an endpoint", () => {
    const s3 = { ...defaults, backend: "s3", s3Bucket: "bucket" };
    assert.equal(sccacheEnv(s3, { AWS_REGION: "us-east-2" }).vars.SCCACHE_REGION, "us-east-2");
    assert.equal(sccacheEnv(s3, { AWS_DEFAULT_REGION: "us-west-1" }).vars.SCCACHE_REGION, "us-west-1");
    assert.equal(sccacheEnv({ ...s3, s3Endpoint: "https://r2.example" }, {}).vars.SCCACHE_REGION, "auto");
    assert.equal(sccacheEnv(s3, {}).vars.SCCACHE_REGION, undefined);
  });

  test("s3 server-side encryption modes", () => {
    const s3 = { ...defaults, backend: "s3", s3Bucket: "bucket" };
    assert.equal(sccacheEnv({ ...s3, s3ServerSideEncryption: "aws:kms" }, {}).vars.SCCACHE_S3_SERVER_SIDE_ENCRYPTION_AWS_KMS, "true");
    const kms = sccacheEnv({ ...s3, s3KmsKeyId: "arn:key" }, {}).vars;
    assert.equal(kms.SCCACHE_S3_SERVER_SIDE_ENCRYPTION_KMS_KEY_ID, "arn:key");
    assert.equal(kms.SCCACHE_S3_SERVER_SIDE_ENCRYPTION_AWS_KMS, undefined);
    assert.throws(() => sccacheEnv({ ...s3, s3ServerSideEncryption: "AES256", s3KmsKeyId: "arn:key" }, {}), /s3-kms-key-id/);
    assert.throws(() => sccacheEnv({ ...s3, s3ServerSideEncryption: "yes" }, {}), /s3-server-side-encryption/);
  });

  test("wrappers and incremental can be turned off or on", () => {
    const { vars } = sccacheEnv(
      { ...defaults, backend: "local", rustcWrapper: false, cmakeLauncher: true, disableIncremental: false },
      { SCCACHE_IDLE_TIMEOUT: "300" },
    );
    assert.deepEqual(vars, {
      CMAKE_C_COMPILER_LAUNCHER: "/opt/sccache/sccache",
      CMAKE_CXX_COMPILER_LAUNCHER: "/opt/sccache/sccache",
    });
  });

  test("rejects unknown backends", () => {
    assert.throws(() => sccacheEnv({ ...defaults, backend: "redis" }, {}), /Invalid backend/);
  });
});

test("releaseTarget", () => {
  assert.equal(releaseTarget("linux", "x64"), "x86_64-unknown-linux-musl");
  assert.equal(releaseTarget("darwin", "arm64"), "aarch64-apple-darwin");
  assert.equal(releaseTarget("win32", "x64"), "x86_64-pc-windows-msvc");
  assert.throws(() => releaseTarget("aix", "ppc64"));
});

test("normalizeVersion", () => {
  assert.equal(normalizeVersion("0.21.0"), "0.21.0");
  assert.equal(normalizeVersion("v0.21.0"), "0.21.0");
  assert.equal(normalizeVersion("v0.10.0-pre.1"), "0.10.0-pre.1");
  assert.throws(() => normalizeVersion("0.21"));
});

describe("stats", () => {
  const empty = { counts: {}, adv_counts: {} };

  test("summary for an unused server", () => {
    assert.match(statsSummary({ stats: { compile_requests: 0 } }), /not used/);
  });

  test("summary with hits and misses", () => {
    const summary = statsSummary({
      cache_location: "GHA, name: sccache",
      stats: {
        compile_requests: 10,
        requests_not_cacheable: 2,
        cache_hits: { counts: { Rust: 6, C: 1 } },
        cache_misses: { counts: { Rust: 1 } },
        cache_errors: empty,
        cache_read_errors: 0,
        cache_write_errors: 1,
      },
    });
    assert.match(summary, /\| C \| 1 \| 0 \|/);
    assert.match(summary, /\| Rust \| 6 \| 1 \|/);
    assert.match(summary, /\*\*7\*\* \| \*\*1\*\*/);
    assert.match(summary, /87\.5%/);
    assert.match(summary, /Cache write errors \| 1/);
    assert.doesNotMatch(summary, /read errors/);
  });

  test("storageErrors", () => {
    assert.equal(storageErrors({ stats: { cache_errors: { counts: { Rust: 2 } }, cache_read_errors: 1, cache_write_errors: 3 } }), 6);
    assert.equal(storageErrors({ stats: { cache_errors: empty, cache_read_errors: 0, cache_write_errors: 0 } }), 0);
  });
});
