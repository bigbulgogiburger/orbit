#!/bin/bash
# 사용: uat-aside.sh <레인 스크립트.js>   (UAT_RUN 필요 · 머리말 UAT.* 자동 포함 · 170초 제한)
set -uo pipefail
JS="$1"; RUN="${UAT_RUN:?UAT_RUN 이 필요하다}"; D="$(cd "$(dirname "$0")" && pwd)"
TMP=$(mktemp -d); cat "$D/aside-prelude.js" "$JS" > "$TMP/run.js"
timeout 170 aside repl --file "$TMP/run.js" > "$TMP/out.txt" 2>&1; rc=$?
node "$D/aside-extract.mjs" "$TMP/out.txt" "$RUN/shots"
rm -rf "$TMP"; exit $rc
