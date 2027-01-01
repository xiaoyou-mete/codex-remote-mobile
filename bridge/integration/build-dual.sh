#!/bin/sh
# Standalone lab build. Do not install this binary or change launch settings.
set -eu
cd "$(dirname "$0")/.."
test "$(uname -s)" = Darwin
test "$(uname -m)" = arm64
base="$PWD/.build/dual"
version=0.180.0-alpha.5.1
src="$base/codex-rust-v$version/codex-rs"
patchfile="$PWD/integration/dual-stdio.patch"
mkdir -p "$base"
cd "$base"
if [ ! -f codex.tar.gz ]; then
  curl -fLsS --retry 2 "https://codeload.github.com/openai/codex/tar.gz/refs/tags/rust-v$version" -o codex.tar.gz.part
  mv codex.tar.gz.part codex.tar.gz
fi
printf '%s  codex.tar.gz\n' 6531ad0b62fe402b98ccdee74a2ddc7fa4e012ac72dee0f8d57fc91dd89047b4 | shasum -a 256 -c -
if [ ! -d "$src" ]; then
  tar -xzf codex.tar.gz
fi
cd "$src"
if ! grep -q 'CODEX_BRIDGE_TEST_DUAL' app-server/src/lib.rs; then
  patch -p1 < "$patchfile"
fi
# Do not resolve unrelated host binaries (e.g. the entire V8 source tree).
if grep -q 'rusty_v8.git' Cargo.toml; then
  sed -i.bak -E '/^    "(code-mode-host|code-mode-runtime|voice-host|v8-poc)",/d; /v8 = .*rusty_v8/d' Cargo.toml
fi
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0
cargo +stable build -j 5 --bin codex -p codex-cli
