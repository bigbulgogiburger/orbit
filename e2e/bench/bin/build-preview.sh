#!/usr/bin/env bash
# bash bin/build-preview.sh <snapshot commit-ish> <worktree-with-web>
set -euo pipefail
BIN=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
exec bash "$BIN/build-after.sh" snap "${1:-}" "${2:-}"
