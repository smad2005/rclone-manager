# Building the Android APK

The Android build normally runs in GitHub Actions
(`.github/workflows/release-android.yml`, manual `workflow_dispatch` on
`ubuntu-22.04`). This document describes the equivalent **Docker** build,
which produces the same unsigned release APK without installing the
toolchain (Node, Go, Rust, JDK 17, Android SDK/NDK) on the host.

Files:

| File | Purpose |
| --- | --- |
| `Dockerfile.android` | Build image: Node 22 + Go + Rust (Android targets) + JDK 17 + Android SDK platform 36 / NDK 26.1.10909125, then `npm run tauri android build` |
| `docker-compose.android.yml` | One-shot build service using the image above (the server image in `docker-compose.yml` is unchanged) |
| `.dockerignore` | Keeps host build outputs out of the image build context |

## Prerequisites

- Docker with BuildKit (Docker Desktop, or Docker Engine + Compose v2).
- ~15 GB free disk for the image and build caches (first build downloads a
  lot: toolchains, npm/Gradle/Cargo dependencies, rclone sources).
- Network access during the build (npm, crate, Gradle and rclone downloads).

## Quick start (Compose)

Default target is `aarch64` (arm64 phones):

```bash
docker compose -f docker-compose.android.yml run --rm android
# or
docker compose -f docker-compose.android.yml up
```

Both run the service's one-shot `CMD` without `--build`; `run --rm` just
avoids leaving a stopped container behind. The resulting APK lands in
`./dist-android/` on the host
(`rclone-manager-android-aarch64.apk`).

The checkout is bind-mounted live at `/src`, so switching branches or editing
project sources takes effect on the next `run --rm android` **without
`--build`**. The image only needs rebuilding when `Dockerfile.android`
changes (toolchains, SDK/NDK, `RCLONE_REF`); if the image does not exist yet,
Compose builds it on the first run.

`node_modules`, the cloned rclone sources, the Android SDK/NDK
(`/opt/android-sdk`) and the build caches (compiled Rust artifacts in
`backend/target`, the crate registry, Gradle, Go modules/build cache) live in
named Docker volumes declared in `docker-compose.android.yml`, seeded from the
image on first use. Repeat runs only recompile what changed
instead of starting cold in a throwaway container. The `android` service sets
`CARGO_INCREMENTAL=1` to speed up local edits to Rust code (Cargo disables it
for release builds by default); this affects only the Compose build, not the
CI release workflow, and grows the cargo-target volume. Reset them (e.g. after
changing the Rust toolchain in `Dockerfile.android`) with:

```bash
docker compose -f docker-compose.android.yml down -v
```

### Choosing the architecture

`TAURI_TARGET` accepts the same short target names as the CI matrix:

| `TAURI_TARGET` | Rust target | Release file arch |
| --- | --- | --- |
| `aarch64` (default) | `aarch64-linux-android` | `arm64` |
| `armv7` | `armv7-linux-androideabi` | `armv7` |
| `x86_64` | `x86_64-linux-android` | `x64` |
| `i686` | `i686-linux-android` | `x86` |

```bash
TAURI_TARGET=armv7  docker compose -f docker-compose.android.yml run --rm android
TAURI_TARGET=x86_64 docker compose -f docker-compose.android.yml run --rm android
TAURI_TARGET=i686   docker compose -f docker-compose.android.yml run --rm android
```

## Plain Docker (without Compose)

Plain `docker run` uses the sources baked into the image, so source changes
need a `docker build` (unlike the Compose service above, which bind-mounts
them live):

```bash
# Build the image (once, and after Dockerfile.android changes)
docker build -f Dockerfile.android -t rclone-manager-android-builder .

# Build an APK (output goes to ./dist-android)
mkdir -p dist-android
docker run --rm -v "$PWD/dist-android:/out" rclone-manager-android-builder

# Another architecture: rebuild with the matching build arg
docker build -f Dockerfile.android --build-arg TAURI_TARGET=x86_64 \
    -t rclone-manager-android-builder .
docker run --rm -e TAURI_TARGET=x86_64 -v "$PWD/dist-android:/out" \
    rclone-manager-android-builder
```

Pin a specific rclone release instead of the default branch:

```bash
docker build -f Dockerfile.android --build-arg RCLONE_REF=v1.74.0 \
    -t rclone-manager-android-builder .
```

## Signing the APK

The Compose build signs the APK automatically: on the first run it creates
a keystore (`release.keystore` + generated password in
`keystore-pass.txt`) inside the persistent `android-keystore` Docker volume
(`/keystore` in the container) and signs with it; later runs reuse the same
key, so updates install over previously installed versions. The signed
output is `dist-android/rclone-manager-android-<arch>-signed.apk` (the
unsigned APK is kept next to it).

**Back up that volume** (`docker volume ls` shows it as
`rclone-manager_android-keystore`): losing the keystore means no future
build can update an app installed with it — Android rejects installs
signed with a different key. `docker compose -f docker-compose.android.yml down -v`
deletes it together with the caches.

Manual signing with your own keystore remains possible if you dismount
`/keystore` and sign on the host:

```bash
apksigner sign --ks release.keystore --ks-key-alias release \
    --out dist-android/rclone-manager-android-aarch64-signed.apk \
    dist-android/rclone-manager-android-aarch64.apk
```

(For quick on-device testing without signing, build debug APKs locally with
`npm run tauri android dev` instead.)

## How it works

`Dockerfile.android` mirrors the CI workflow step by step:

1. Base `node:22-bookworm` (npm), apt JDK 17 + build tools.
2. Go copied from the official `golang` image — `backend/core/build.rs`
   compiles librclone from rclone sources with it.
3. Android SDK: `platforms;android-36` (matches `compileSdk`/`targetSdk` in
   `backend/desktop/gen/android/app/build.gradle.kts`), `build-tools;36.0.0`,
   `ndk;26.1.10909125` (same NDK as CI), licenses accepted.
4. Rust stable with all four Android targets.
5. `npm ci`, copy the project (host `node_modules`/`backend/target` excluded
   via `.dockerignore`), clone rclone into `/src/rclone`
   (`RCLONE_SRC_DIR`, like CI).
6. `npm run tauri android build -- --target <TAURI_TARGET> --features mobile -- --no-default-features`
   with `RUSTFLAGS=-C link-arg=-Wl,-z,max-page-size=16384` (16 KB page size,
   like CI). The wrapper (`scripts/tauri.cjs`) derives the reproducible
   `versionCode` from the app version, same as local/CI builds.
7. The built APK is copied to the mounted `/out` directory
   (`./dist-android` on the host).

The first build takes a while (toolchains + full compile of the Rust and
Go code). Compose then bind-mounts the checkout at `/src`, so source changes
do not rebuild the image; `COPY . .` in the image only seeds the named
volumes (`node_modules`, `/src/rclone`, caches) on first use.

## Running tests in Docker

Profile-gated one-shot test services (no APK is built):

```bash
# everything: Go patch tests + Rust clippy/tests + Android unit tests
docker compose -f docker-compose.android.yml --profile test run --rm test

# parts of it
docker compose -f docker-compose.android.yml --profile test run --rm test-go
docker compose -f docker-compose.android.yml --profile test run --rm test-rust
docker compose -f docker-compose.android.yml --profile test run --rm test-android

# frontend lints (eslint + prettier check)
docker compose -f docker-compose.android.yml --profile test run --rm lint-frontend
```

- `test-go` stages `backend/core/librclone_patches/*.go` into the rclone
  sources copy (`/src/rclone/librclone/patch_*.go`, same as `build.rs` does)
  and runs `go test ./librclone/`.
- `test-rust` runs clippy for the Android target (`-D warnings`,
  `LIBRCLONE_SKIP_LINK_CHECK=1`) and the host-target unit tests of
  `rclone-manager-core`. Four tests that depend on the host environment are
  skipped in the container; CI runs them on the host.
- `test-android` runs the Kotlin unit tests the same way CI does:
  `./gradlew :app:testArm64DebugUnitTest -x :app:rustBuildArm64Debug`.
- `lint-frontend` runs `npx eslint "**/*.{ts,html}"`,
  `npx prettier --check "**/*.{ts,html,scss,json}"` and `npx knip --no-config-hints`
  against the live sources.

Sources are bind-mounted live (`.:/src:cached`), so test runs pick up edits
without rebuilding the image; `node_modules`, the rclone sources copy and
all caches (Cargo target/registry, Gradle, Go modules/build cache,
librclone output) live in named volumes seeded from the image on first use.
Don't run a test service concurrently with the APK build — they share the
Cargo target volume and would contend on its lock.

## Refreshing the seeded volumes after a branch switch

Because `.:/src` shadows `/src/node_modules` and `/src/rclone`, those two
directories are named volumes (`android-node-modules`, `android-rclone-src`)
instead of coming from the bind mount. They are seeded once from the image,
so a later branch switch that changes `package-lock.json`, `Cargo.lock` or
`RCLONE_REF` does not update them automatically. Refresh them individually:

```bash
# after package-lock.json changed
docker compose -f docker-compose.android.yml run --rm --no-deps android npm ci

# after Cargo.lock changed (new crates)
docker compose -f docker-compose.android.yml run --rm --no-deps android \
    cargo fetch --manifest-path backend/Cargo.toml \
    --target aarch64-linux-android --target armv7-linux-androideabi \
    --target x86_64-linux-android --target i686-linux-android

# after RCLONE_REF or RCLONE_GIT_URL changed: rebuild the image, then recreate
# the rclone source volume
docker compose -f docker-compose.android.yml build android
docker volume rm rclone-manager_android-rclone-src
```

`run --rm --no-deps android <command>` overrides the service's `CMD` while
keeping its volumes. Removing `android-node-modules`, `android-rclone-src` or
`android-sdk` lets the next run re-seed them from the current image — do that
for `android-sdk` whenever the `sdkmanager` packages in `Dockerfile.android`
change, since an existing volume hides components added to the image. Prefer
targeted volume removal over `down -v`, which also deletes `android-keystore`.

Note the mounted tree is shared with the host — if the host also builds
natively, keep in mind the Gradle/Cargo caches in the volumes are
Linux-shaped.
