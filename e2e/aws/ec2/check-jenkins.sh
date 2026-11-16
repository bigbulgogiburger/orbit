#!/bin/bash
# Jenkins 확인 — 서버 안에서 sudo 로. 임시 admin 비밀번호는 화면에 내지 않는다.
P=$(cat /var/lib/jenkins/secrets/initialAdminPassword)
curl -s -u "admin:$P" "http://127.0.0.1:8080/pluginManager/api/json?tree=plugins%5BshortName,version,active%5D" \
 | python3 -c 'import json,sys; ps=json.load(sys.stdin)["plugins"]; print("plugins", len(ps), sorted(p["shortName"]+"@"+p["version"] for p in ps if p["shortName"] in ("git","git-client","credentials","ssh-credentials","scm-api")))'
curl -s -u "admin:$P" "http://127.0.0.1:8080/job/orbit-e2e-deploy/api/json?tree=name,buildable,property%5BparameterDefinitions%5Bname%5D%5D" ; echo
curl -s -u "admin:$P" "http://127.0.0.1:8080/job/orbit-e2e-deploy/config.xml" | grep -E "GitSCM|<url>|BranchSpec" -A1 | head -8
curl -s -u "admin:$P" "http://127.0.0.1:8080/computer/(built-in)/api/json?tree=offline,temporarilyOffline,offlineCauseReason" ; echo
