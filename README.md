# setup-sccache

A GitHub Action that installs [sccache](https://github.com/mozilla/sccache) and configures it for
the rest of the job. Compilations are cached in the GitHub Actions cache by default, or in
[S3](https://github.com/mozilla/sccache/blob/main/docs/S3.md) or any S3-compatible service such as
Cloudflare R2.

It caches Rust crates built with Cargo, C and C++ built with GCC, Clang or MSVC, and CUDA built with
`nvcc`, so it suits Rust projects, C and C++ projects using CMake, Make or similar build systems, and
projects that mix them, such as Rust crates with native dependencies.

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

### GitHub Actions cache limits

GitHub [limits](https://docs.github.com/en/actions/reference/limits) each repository to
**200 cache uploads and 1,500 cache downloads a minute**, shared by every job running at the time,
and neither limit can be raised. sccache stores one cache entry per compilation, such as one per crate,
so it reaches these limits much sooner than `actions/cache`, which stores one archive per job:

- A cold build of a project with a few hundred crates can make more than 200 uploads in a minute on
  its own, and a matrix multiplies that.
- Once over a limit, uploads and downloads fail until the minute is up. sccache keeps compiling, but
  those results are not stored or reused, and they show up as cache errors in the job summary.

To stay under the limits, write to the cache from as few jobs as possible and make the rest read-only,
for example by only writing from the default branch, or from one leg of a matrix:

```yaml
  - uses: lockyer-labs/setup-sccache@v0.1.0
    with:
      read-only: ${{ github.ref != 'refs/heads/main' || matrix.os != 'ubuntu-24.04' }}
```

The cache also holds 10 GB per repository by default, evicts the least recently used entries beyond
that, and removes entries that have not been used for 7 days. For large projects or wide matrices, the
`s3` backend has none of these limits.

### Where to put an S3 bucket

sccache makes at least one request to the bucket for every cacheable compilation, so the bucket's
distance from the runners adds to every one of them. Put it in the region closest to where your jobs run.

Where the runners are depends on the CI provider. This table groups providers by where their runners'
traffic reaches the internet, as measured by [runnersbench](https://runnersbench.com/#s-locations) in
December 2026. The locations are approximate, from IP addresses, and providers can move or add regions,
so check with yours.

| Runners in | CI providers | AWS S3 region | Other S3-compatible storage |
| --- | --- | --- | --- |
| US East: Virginia, New York, South Carolina | Bitrise (macOS), Buildkite, Celesto, CircleCI, Depot, Groundbox (x64, arm64), Latchkey, Monk CI, Namespace, StarSling, WarpBuild (arm64) | `us-east-1` | R2 with the `enam` location hint |
| US Central: Ohio, Illinois, Iowa, Texas | Beam, Bitrise (x64), FlameWill, GitHub (arm64), WarpBuild (x64) | `us-east-2` | R2 with `enam` |
| US West: Oregon, Washington | Archil, GitHub (x64), Instabox, Luxor | `us-west-2` | R2 with `wnam` |
| US West: California, Arizona, Nevada | Blacksmith, GitHub (macOS), Groundbox (macOS), WarpBuild (macOS) | `us-west-1` | R2 with `wnam` |
| Canada: Quebec | Heaven, Jog, Jog Max | `ca-central-1` | OVHcloud Object Storage in `BHS` |
| Western Europe: France, UK | Avrea (x64), boat, Checklane, Homemade, Tuist (x64) | `eu-west-3` (Paris), `eu-west-2` (London) | OVHcloud Object Storage in `GRA` or `RBX`; R2 with `weur` |
| Central Europe: Germany | Run Cloud, Tuist (macOS), Ubicloud | `eu-central-1` | Hetzner Object Storage in `fsn1`; R2 with `weur` |
| Northern Europe: Finland, Estonia | Avrea (arm64, macOS), RunJob | `eu-north-1` | Hetzner Object Storage in `hel1`; R2 with `eeur` |

Runloft is left out because its traffic leaves through Cloudflare, which hides where its runners are.

Cost matters as well as distance, because every cache hit is a download:

- AWS S3 charges for data transferred out to the internet. Transfers to AWS compute in the same region
  are free, which can help with providers whose runners run on AWS.
- Cloudflare R2 charges nothing for data transferred out. Its buckets do not have a region: a location
  hint, given when you create the bucket, chooses roughly where it is stored.
- Several providers run on OVHcloud or Hetzner, whose object storage in the same location keeps
  traffic inside their networks.

See [Cloudflare R2 and other S3-compatible services](#cloudflare-r2-and-other-s3-compatible-services)
for the inputs to use with storage outside AWS.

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

## Benchmarks

The [Benchmark workflow](.github/workflows/benchmark.yml) builds three open source Rust projects from
clean with `cargo build --locked`, on `ubuntu-24.04` runners, with either the GitHub Actions cache or
a Cloudflare R2 bucket with the `wnam` location hint:

- **Without sccache** is plain Cargo, as before adding this action.
- **Empty cache** uses the action with nothing in the cache yet, as on the first run.
- **Warm cache** uses the action in a later job, on a different VM, reading what the first run stored.

Runner VMs vary a lot in speed, so each job also builds without sccache first, and each sccache build
is compared with the build without it on the same VM. These are from December 2026: one
[GitHub Actions cache run](https://github.com/lockyer-labs/setup-sccache/actions/runs/48069534288),
with uv's warm cache from a [second run](https://github.com/lockyer-labs/setup-sccache/actions/runs/48075836326),
and two R2 runs ([empty cache](https://github.com/lockyer-labs/setup-sccache/actions/runs/48082481725),
[warm cache](https://github.com/lockyer-labs/setup-sccache/actions/runs/48090152177)).

| Project | Cache | Without sccache | Empty cache | Warm cache | Failed uploads |
| --- | --- | ---: | ---: | ---: | ---: |
| [typst](https://github.com/typst/typst) v0.15.1 | GitHub Actions | 359 s | 435 s (1.08× slower) | 60 s (**5.2× faster**) | 0 |
| | R2 | 366 s | 351 s (1.06× slower) | 77 s (**5.3× faster**) | 0 |
| [uv](https://github.com/astral-sh/uv) 0.13.13 | GitHub Actions | 164 s | 272 s (2.0× slower) | 118 s (**1.1× faster**) | 109 |
| | R2 | 147 s | 253 s (1.6× slower) | 85 s (**1.6× faster**) | 0 |
| [ripgrep](https://github.com/BurntSushi/ripgrep) 16.0.0 | GitHub Actions | 13 s | 9 s (1.4× faster) | 9 s (**1.3× faster**) | 0 |
| | R2 | 13 s | 11 s (1.3× faster) | 5 s (**2.6× faster**) | 0 |

"Without sccache" is the mean of the two builds without it. They differed by up to 50% between VMs,
so treat these numbers as rough. Every warm build hit every cacheable crate, except uv with the GitHub
Actions cache, which hit 932 of 933.

- **Medium and large projects gain the most.** With every crate cached, typst built about 5× faster.
- **Small projects gain less.** Build scripts, proc-macros and linking can't be cached, and they take
  up much of ripgrep's build. Its first build was faster even with an empty cache, probably because the
  action turns off incremental compilation, which only costs time on a clean build.
- **The first build is slower,** because it uploads every result. uv's took 1.6× as long with R2,
  which has no rate limit, so this is the cost of 933 uploads rather than of failed ones.
- **Large projects hit the GitHub Actions cache's rate limit.** uv's first build stored 933 results in
  about 4.5 minutes, just over the [limit](#github-actions-cache-limits) of 200 uploads a minute, and
  109 uploads failed. R2 stored all of them.
- **R2 was as fast as the GitHub Actions cache, or faster.** Its warm builds were faster for uv and
  ripgrep and the same for typst. Cache reads from R2 averaged 0.12 to 0.20 s, against 0.07 and 0.27 s
  in the two GitHub Actions cache runs, so with one run each this may be the VMs as much as the cache.
  The second R2 run's first job also built against a full cache, on another VM: ripgrep was 1.9×,
  typst 3.6× and uv 1.2× faster than without sccache.
- **uv gains the least.** Much of its build is linking its large binaries and compiling build scripts
  and proc-macros, none of which can be cached.

## Development

```sh
mise install
actionlint
node --test .github/test/lib.test.mjs
```

The [Test workflow](.github/workflows/test.yml) builds a small crate twice with each backend and checks
that the second build hits the cache. The S3 job uses [versitygw](https://github.com/versity/versitygw)
as a local S3 server.

The Benchmark workflow uses the GitHub Actions cache by default. To benchmark Cloudflare R2 instead,
create an R2 bucket and an R2 API token with Object Read & Write access to it, then set these on the
repository and run the workflow with `backend: r2`:

- Variables: `R2_BUCKET` and `CLOUDFLARE_ACCOUNT_ID`.
- Secrets: `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`, the token's S3 credentials.

## Sponsor

If this action saves you build time, consider [sponsoring @daniellockyer on GitHub](https://github.com/sponsors/daniellockyer).

## License

[MIT](LICENSE)
