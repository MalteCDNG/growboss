#!/usr/bin/env bash
# Build the web assets once, then statically link the controller for both Pi OS ABIs.
set -euo pipefail
cd "$(dirname "$0")"
command -v zig >/dev/null || { echo "Zig 0.14.1 fehlt im PATH." >&2; exit 1; }
rustup target add aarch64-unknown-linux-musl armv7-unknown-linux-musleabihf
(cd web && npm ci --ignore-scripts --no-audit --no-fund && npm run build)
export CC_aarch64_unknown_linux_musl="$PWD/zig-cc.sh"
export CC_armv7_unknown_linux_musleabihf="$PWD/zig-cc.sh"
export CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER=rust-lld
export CARGO_TARGET_ARMV7_UNKNOWN_LINUX_MUSLEABIHF_LINKER=rust-lld
cargo build --locked --release --target aarch64-unknown-linux-musl --target armv7-unknown-linux-musleabihf
python3 package.py
