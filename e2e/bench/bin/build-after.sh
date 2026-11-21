#!/usr/bin/env bash
# bash bin/build-after.sh <base|after> <commit-ish>
set -euo pipefail
BIN=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
NAME=${1:-}
REV=${2:-}
WEBFROM=${3:-}
case "$NAME:$REV:$WEBFROM" in
  base:?*:|after:?*:|snap:?*:?*) ;;
  *) echo "usage: build-after.sh <base|after> <commit-ish>" >&2; exit 2 ;;
esac

REPO=$(node "$BIN/config.mjs" repoDir)
WORK=$(node "$BIN/config.mjs" workDir)
BUILDS=$(node "$BIN/config.mjs" buildDir)
OUT="$BUILDS/$NAME"
if [ -e "$OUT" ] || [ -L "$OUT" ]; then
  echo "Build output already exists: $OUT" >&2
  exit 1
fi
COMMIT=$(git -C "$REPO" rev-parse --verify --end-of-options "$REV^{commit}")
TEMP_DIR=$(mktemp -d "$WORK/.pack-XXXXXX")
CHECKOUT="$TEMP_DIR/checkout"
cleanup() {
  if [ -d "$CHECKOUT" ]; then
    if [ -d "$CHECKOUT/node_modules" ] || [ -L "$CHECKOUT/node_modules" ]; then
      node "$BIN/config.mjs" --unlink-build-deps "$CHECKOUT" || return 1
    fi
    git -C "$REPO" worktree remove --force "$CHECKOUT" || return 1
  fi
  if [ -n "${TGZ:-}" ]; then rm -f -- "$TEMP_DIR/$TGZ"; fi
  rmdir -- "$TEMP_DIR"
}
trap cleanup EXIT
git -C "$REPO" worktree add -q --detach "$CHECKOUT" "$COMMIT"
test -z "$(git -C "$CHECKOUT" status --porcelain)"
node "$BIN/config.mjs" --link-build-deps "$CHECKOUT"
if [ "$NAME" = snap ]; then
  test -f "$WEBFROM/web/.build-stamp"
  git -C "$CHECKOUT" rm -rq -- web
  mkdir -- "$CHECKOUT/web"
  cp -R -- "$WEBFROM/web/." "$CHECKOUT/web/"
fi
TGZ=$(cd -- "$CHECKOUT" && npm pack --silent --pack-destination "$TEMP_DIR")
test -f "$TEMP_DIR/$TGZ"
mkdir -p -- "$BUILDS"
mkdir -- "$OUT"
tar -xzf "$TEMP_DIR/$TGZ" -C "$OUT"
SHORT=$(git -C "$CHECKOUT" rev-parse --short HEAD)
cp -- "$TEMP_DIR/$TGZ" "$OUT/orbit-$SHORT.tgz"
if [ "$NAME" = snap ]; then
  printf 'PREVIEW: %s with a separately built web/\n' "$COMMIT" > "$OUT/package/PREVIEW.txt"
fi
node "$BIN/build-record.mjs" "$NAME" "$COMMIT" "$OUT/orbit-$SHORT.tgz"
