# setup-sccache

A GitHub Action that installs [sccache](https://github.com/mozilla/sccache) and configures it for
the rest of the job. Compilations are cached in the GitHub Actions cache by default, or in
[S3](https://github.com/mozilla/sccache/blob/main/docs/S3.md) or any S3-compatible service such as
Cloudflare R2.

It sets `RUSTC_WRAPPER` so Cargo builds go through sccache, and at the end of the job it prints the
cache statistics and adds them to the job summary.

## Usage

### GitHub Actions cache

```yaml
steps:
  - uses: actions/checkout@v7
  - uses: lockyer-labs/setup-sccache@v0.1.0
  - run: cargo build --locked
```

### S3

sccache reads AWS credentials from the environment, so configure them in an earlier step, or at
least before the first compilation. With OIDC:

```yaml
permissions:
  contents: read
  id-token: write

steps:
  - uses: actions/checkout@v7
  - uses: aws-actions/configure-aws-credentials@v6
    with:
      role-to-assume: arn:aws:iam::123456789012:role/sccache
      aws-region: eu-west-1
  - uses: lockyer-labs/setup-sccache@v0.1.0
    with:
      backend: s3
      s3-bucket: my-sccache-bucket
      s3-key-prefix: ${{ github.repository }}/
  - run: cargo build --locked
```

The region comes from `AWS_REGION`, which `configure-aws-credentials` sets. The role needs
`s3:GetObject`, `s3:PutObject` and `s3:ListBucket`. See sccache's
[S3 permissions](https://github.com/mozilla/sccache/blob/main/docs/S3.md#permissions) for why.

### Cloudflare R2 and other S3-compatible services

```yaml
steps:
  - uses: lockyer-labs/setup-sccache@v0.1.0
    with:
      backend: s3
      s3-bucket: sccache
      s3-endpoint: https://${{ vars.CLOUDFLARE_ACCOUNT_ID }}.r2.cloudflarestorage.com
  - run: cargo build --locked
    env:
      AWS_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}
      AWS_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}
```

`s3-region` defaults to `auto` when `s3-endpoint` is set.

### Read-only caches for pull requests

Writing only from the default branch stops pull requests from filling or poisoning the cache:

```yaml
  - uses: lockyer-labs/setup-sccache@v0.1.0
    with:
      read-only: ${{ github.ref != 'refs/heads/main' }}
```

For a public S3 bucket that pull requests from forks can read without credentials, also set
`s3-no-credentials: true`.

### C and C++

Set `cmake-launcher: true` for CMake projects. For anything else, prefix the compiler, for example
`CC="sccache gcc"`, or put `${{ steps.sccache.outputs.path }}` in front of it.

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `version` | `0.21.0` | sccache version, or `latest` |
| `backend` | `gha` | `gha`, `s3` or `local` |
| `read-only` | `false` | Read from the cache but never write to it |
| `rustc-wrapper` | `true` | Set `RUSTC_WRAPPER` |
| `cmake-launcher` | `false` | Set `CMAKE_C_COMPILER_LAUNCHER` and `CMAKE_CXX_COMPILER_LAUNCHER` |
| `disable-incremental` | `true` | Set `CARGO_INCREMENTAL=0`. See [Incremental builds](#incremental-builds) |
| `summary` | `true` | Add cache statistics to the job summary |
| `token` | `github.token` | Used to look up the latest release when `version` is `latest` |
| `gha-version` | | Namespace for GitHub Actions cache entries. Change it to start from an empty cache |
| `s3-bucket` | | Bucket name. Required for `backend: s3` |
| `s3-region` | `AWS_REGION` | Region. Falls back to `AWS_DEFAULT_REGION`, then to `auto` if `s3-endpoint` is set |
| `s3-endpoint` | | Endpoint for S3-compatible services |
| `s3-key-prefix` | | Prefix for every object key, to share a bucket |
| `s3-use-ssl` | | `true` or `false`: whether to use HTTPS when `s3-endpoint` has no scheme |
| `s3-virtual-host-style` | `false` | Use virtual-host-style addressing |
| `s3-server-side-encryption` | | `AES256` or `aws:kms` |
| `s3-kms-key-id` | | KMS key for SSE-KMS with a customer-managed key |
| `s3-no-credentials` | `false` | Send anonymous requests, for a public bucket |

Every input maps to one of sccache's `SCCACHE_*` environment variables, which the action exports for
later steps. Set any other sccache variable, such as `SCCACHE_CACHE_SIZE`, in your workflow's `env`.

## Outputs

| Output | Description |
| --- | --- |
| `path` | Absolute path to the sccache binary |
| `version` | Installed version, such as `0.21.0` |
| `backend` | Backend in use. `local` if `gha` was requested but the cache service was not available |

## Notes

### Incremental builds

sccache cannot cache crates that Cargo builds incrementally, and Cargo builds workspace members
incrementally in the `dev` profile by default. Incremental artifacts are rarely reused in CI anyway,
so the action sets `CARGO_INCREMENTAL=0`. Set `disable-incremental: false` to keep Cargo's default.

sccache also never caches binaries, proc-macros or `cdylib` crates, which is why the summary lists
some requests as not cacheable.

### The GitHub Actions cache

sccache stores one cache entry per compilation and needs the job's `ACTIONS_RUNTIME_TOKEN` to do so.
Only JavaScript actions can read that token, so this action exports it, along with
`ACTIONS_RESULTS_URL`, to every later step in the job. Anything those steps run, such as build
scripts, can then read and write the cache too. Use `read-only` for jobs that build untrusted code.

If the cache service is not available, for example when running under
[act](https://github.com/nektos/act), the action warns and uses the local disk instead.

The GitHub Actions cache is limited to 10 GB per repository by default and evicts least recently used
entries. sccache keeps building if it is rate limited, but those results are not stored.

### Credentials

sccache starts a server process on the first compilation, and that server keeps the environment it
started with. Credentials therefore have to be available to the step that first compiles something,
not necessarily to this action. If credentials change partway through a job, run
`sccache --stop-server` so the next compilation starts a new server.

### Runners

Works on Linux, macOS and Windows, on x64 and arm64. The binary comes from sccache's GitHub release
and its SHA-256 checksum is verified. Self-hosted runners keep it in the runner's tool cache, so
later jobs skip the download.

The action stops the sccache server at the end of the job.

## Development

```sh
mise install
actionlint
node --test .github/test/lib.test.mjs
```

The [Test workflow](.github/workflows/test.yml) builds a small crate twice with each backend and checks
that the second build hits the cache. The S3 job uses [versitygw](https://github.com/versity/versitygw)
as a local S3 server.
