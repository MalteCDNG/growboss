#!/usr/bin/env bash
# Build the web assets once and compile one Pi OS ABI at a time.
set -euo pipefail
cd "$(dirname "$0")"
usage() { echo "Usage: $0 [--clean-web] [arm64|armv7|all|amd64] (all = arm64 and armv7)"; }
clean=no
if [[ ${1:-} == --clean-web ]]; then clean=yes; shift; fi
if (( $# > 1 )); then usage >&2; exit 2; fi
abi=${1:-all}
case "$abi" in
    arm64) targets=(aarch64-unknown-linux-musl) ;;
    armv7) targets=(armv7-unknown-linux-musleabihf) ;;
    amd64) targets=(x86_64-unknown-linux-musl) ;;
    all) targets=(aarch64-unknown-linux-musl armv7-unknown-linux-musleabihf) ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
esac
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-1}
export GOMAXPROCS=${GOMAXPROCS:-$CARGO_BUILD_JOBS}
command -v zig >/dev/null || { echo "Zig 0.14.1 fehlt im PATH." >&2; exit 1; }
installed=$(rustup target list --installed)
for target in "${targets[@]}"; do
    if ! grep -Fxq "$target" <<<"$installed"; then rustup target add "$target"; fi
done

# Cache the locked install and the dashboard separately. Source archives
# outside Git and restored caches with different mtimes must work as well.
(
    cd web
    modules=node_modules/.growboss-install
    assets=node_modules/.growboss-dashboard
    key=$({
        node -p '[process.version, process.platform, process.arch].join("-")'
        sha256sum package.json package-lock.json
    } | sha256sum)
    if [[ $clean == yes || ! -f $modules || $(<"$modules") != "$key" ]]; then
        npm ci --ignore-scripts --prefer-offline --no-audit --no-fund --include=dev --include=optional
        echo "$key" > "$modules"
    fi
    hash_tree() {
        find "$@" -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum
    }
    inputs=$({
        sha256sum "$modules" build.mjs index.html ./*.ts ./*.tsx \
            ../../apps/web/{package,tsconfig}.json ../../packages/contracts/{package,tsconfig}.json \
            ../../packages/tsconfig/base.json
        hash_tree ../../apps/web/src ../../apps/web/public/plants ../../packages/contracts/src
    } | sha256sum)
    if [[ $clean == no && -f $assets && -d dist && $(<"$assets") == "$inputs $(hash_tree dist)" ]]; then
        echo 'Dashboard unverändert.'
    else
        node build.mjs
        outputs=$(hash_tree dist)
        echo "$inputs $outputs" > "$assets"
    fi
)
export CC_aarch64_unknown_linux_musl="$PWD/zig-cc.sh"
export CC_armv7_unknown_linux_musleabihf="$PWD/zig-cc.sh"
export CC_x86_64_unknown_linux_musl="$PWD/zig-cc.sh"
export CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER=rust-lld
export CARGO_TARGET_ARMV7_UNKNOWN_LINUX_MUSLEABIHF_LINKER=rust-lld
export CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER=rust-lld
for target in "${targets[@]}"; do
    cargo build --locked --release --target "$target"
done
python3 package.py "$abi"
