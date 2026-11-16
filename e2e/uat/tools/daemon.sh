#!/bin/bash
# 측정 데몬: daemon.sh up|down <e2e|fresh>  — 포그라운드로 뜬다(Herdr pane 에서). 로그인 링크 줄은 화면에서 가린다.
set -uo pipefail
OP="${1:?up|down}"; WHO="${2:?e2e|fresh}"; W=~/development/orbit-wt/UAT43
case "$WHO" in e2e) H=~/.config/orbit; PORT=4747;; fresh) H=~/development/orbit-uat/homes/fresh; PORT=4798;; *) exit 64;; esac
mkdir -p "$H"
if [ "$OP" = down ]; then ORBIT_HOME="$H" node "$W/bin/orbit.mjs" down; exit $?; fi
cd "$W" && ORBIT_HOME="$H" node bin/orbit.mjs up --port "$PORT" 2>&1 | sed -E 's#(로그인 링크[^:]*: ).*#\1<가림 — 로그인 중계 4899 를 쓰세요>#; s#http://127\.0\.0\.1:[0-9]+/login/[^ ]*#<가림>#g'
