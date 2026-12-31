#!/usr/bin/env bash
# Rebuild the extension icons (repo root icon16/32/48/128.png) from the SVGs with headless
# Chromium (transparent background). icon128.png doubles as the Chrome Web Store icon.
#   icon128.png  store icon + manifest 128: 96px artwork, 16px transparent padding (Chrome guideline)
#   icon48       same art cropped edge to edge (viewBox 16 16 96 96)
#   icon32/16    icon-small.svg (thicker strokes, bigger nodes), cropped edge to edge
set -euo pipefail
cd "$(dirname "$0")"
ROOT=$(cd ../.. && pwd)
# Chromium's stderr is silenced below (it is noisy), so check the binary first —
# otherwise a missing browser exits 127 with no message.
command -v "${BROWSER:-chromium}" >/dev/null || { echo "render.sh: '${BROWSER:-chromium}' not found (set BROWSER=…)" >&2; exit 1; }
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
cp icon.svg "$tmp/full.svg"
sed 's/viewBox="0 0 128 128"/viewBox="16 16 96 96"/' icon.svg > "$tmp/tight.svg"
sed 's/viewBox="0 0 128 128"/viewBox="16 16 96 96"/' icon-small.svg > "$tmp/small.svg"
render() { # size src
  printf '<!doctype html><style>html,body{margin:0;background:transparent}img{display:block;width:%spx;height:%spx}</style><img src="%s">' "$1" "$1" "$2" > "$tmp/i$1.html"
  "${BROWSER:-chromium}" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
    --default-background-color=00000000 --window-size="$1,$1" --screenshot="$ROOT/icon$1.png" "file://$tmp/i$1.html" 2>/dev/null
}
render 128 full.svg
render 48 tight.svg
for n in 32 16; do render "$n" small.svg; done
ls -l "$ROOT"/icon*.png
