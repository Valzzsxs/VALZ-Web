#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
cargo build --release --target wasm32-unknown-unknown --locked
mkdir -p dist
cp -R web/. dist/
python3 scripts/catalog.py
wasm-bindgen --target web --out-dir dist --out-name flasher --no-typescript \
  target/wasm32-unknown-unknown/release/valz_flasher.wasm
touch dist/.nojekyll
