#!/usr/bin/env bash
# cc-rs supplies a Rust target triple, whereas Zig expects its own spelling.
set -euo pipefail
case "${TARGET:-}" in
    aarch64-unknown-linux-musl) arch=(-target aarch64-linux-musl) ;;
    armv7-unknown-linux-musleabihf) arch=(-target arm-linux-musleabihf -mcpu=generic+v7a) ;;
    x86_64-unknown-linux-musl) arch=(-target x86_64-linux-musl) ;;
    *) echo "Unexpected SQLite build target: ${TARGET:-}" >&2; exit 1 ;;
esac
args=()
for arg; do
    case "$arg" in
        --target=*|-march=*|-mfpu=*|-mfloat-abi=*) ;;
        *) args+=("$arg") ;;
    esac
done
exec zig cc "${arch[@]}" "${args[@]}"
