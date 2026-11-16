#!/bin/bash
# fresh 데몬 감독(Herdr pane 상주): 데몬이 내려가면 다시 띄운다. RESET 표지가 있으면 홈을 비우고 띄운다(첫 실행 상태).
H=~/development/orbit-uat/homes/fresh; F=~/development/orbit-uat/work/fresh.RESET
while true; do
  if [ -f "$F" ]; then rm -rf "$H"; rm -f "$F"; echo "== fresh 홈 비움 $(date +%H:%M:%S)"; fi
  ~/development/orbit-uat/tools/daemon.sh up fresh
  sleep 1
done
