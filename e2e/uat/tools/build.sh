#!/bin/bash
# 측정 빌드 worktree 고정: build.sh <커밋> → ~/development/orbit-wt/UAT43 (detached). 이미 있으면 그 커밋으로 옮긴다.
set -euo pipefail
C="${1:?커밋}"; W=~/development/orbit-wt/UAT43; R=~/development/orbit
git -C "$R" fetch -q origin
if [ -d "$W" ]; then git -C "$W" checkout -q --detach "$C"; else git -C "$R" worktree add -q --detach "$W" "$C"; fi
git -C "$W" log --oneline -1
