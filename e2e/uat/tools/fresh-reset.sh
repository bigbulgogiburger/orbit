#!/bin/bash
# 첫 실행 상태로: fresh 홈을 비우고 다시 띄운다(감독 루프가 띄움). 끝나면 "fresh 다시 뜸".
touch ~/development/orbit-uat/work/fresh.RESET
ORBIT_HOME=~/development/orbit-uat/homes/fresh node ~/development/orbit-wt/UAT43/bin/orbit.mjs down >/dev/null 2>&1
for i in $(seq 1 60); do sleep 1; [ -f ~/development/orbit-uat/work/fresh.RESET ] && continue; curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4798/ 2>/dev/null | grep -q 200 && { echo "fresh 다시 뜸"; exit 0; }; done
echo "fresh 가 60초 안에 뜨지 않음"; exit 1
