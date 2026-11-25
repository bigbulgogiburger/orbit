#!/bin/bash
# EC2(AL2023) 준비 — ec2-user 로 SSH 접속해 `sudo bash bootstrap.sh` 로 실행. 여러 번 돌려도 같은 결과.
#  1) 도구: git · Java 21 · Node 22
#  2) 시범 앱 서비스 orbit-e2e-app (포트 3000, 로그는 journald) + 배포 도우미(jenkins 는 이것만 sudo)
#  3) Jenkins(war, 127.0.0.1:8080 전용, 처음 설정 마법사는 사람이) + git 플러그인 + 배포 job
#  4) Jenkins 가 GitHub 시범 저장소를 읽을 배포 열쇠(읽기 전용, 공개 열쇠만 밖으로)
set -euo pipefail

REPO_SSH="${REPO_SSH:-git@github.com:bigbulgogiburger/orbit-e2e-app.git}"
APP=/opt/orbit-e2e-app
JHOME=/var/lib/jenkins

echo "== 1) 도구"
dnf install -y -q git java-21-amazon-corretto-headless nodejs22 rsync >/dev/null
if ! command -v node >/dev/null; then ln -sf "$(ls /usr/bin/node-22 /usr/bin/node22 2>/dev/null | head -1)" /usr/local/bin/node; fi
node -v; java -version 2>&1 | head -1; git --version

echo "== 2) 시범 앱 서비스"
id orbit-app >/dev/null 2>&1 || useradd -r -s /sbin/nologin orbit-app
install -d -m 755 "$APP" "$APP/releases"
NODE_BIN="$(command -v node)"
cat > /etc/systemd/system/orbit-e2e-app.service <<EOF
[Unit]
Description=orbit-e2e sample app
After=network-online.target
ConditionPathExists=$APP/current/src/server.js

[Service]
User=orbit-app
WorkingDirectory=$APP/current
Environment=PORT=3000
ExecStart=$NODE_BIN src/server.js
Restart=on-failure
RestartSec=2
SyslogIdentifier=orbit-e2e-app
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF

cat > /usr/local/bin/orbit-e2e-deploy <<'EOF'
#!/bin/bash
# 배포 도우미 — jenkins 가 sudo 로 부르는 유일한 명령. 인자: <작업 폴더> <커밋 40자>
set -euo pipefail
SRC="$1"; COMMIT="$2"; APP=/opt/orbit-e2e-app
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || { echo "ERROR bad commit"; exit 2; }
# Jenkins 작업 폴더는 설정에 따라 workspace/<job> 또는 jobs/<job>/workspace (2.580 은 뒤쪽이었다)
case "$SRC" in /var/lib/jenkins/workspace/orbit-e2e-deploy|/var/lib/jenkins/jobs/orbit-e2e-deploy/workspace) ;; *) echo "ERROR bad workspace"; exit 2;; esac
[[ -f "$SRC/src/server.js" ]] || { echo "ERROR bad workspace"; exit 2; }
DEST="$APP/releases/$COMMIT"
rm -rf "$DEST.tmp"; mkdir -p "$DEST.tmp"
# 작업 폴더는 jenkins 가 쓴다 — 심볼릭 링크는 옮기지 않고(--no-links), COMMIT 은 지운 뒤 새로 쓴다(링크를 따라 root 로 덮어쓰지 않게)
rsync -a --no-links --delete --exclude .git --exclude deploy-result.json "$SRC/" "$DEST.tmp/"
rm -f "$DEST.tmp/COMMIT"; echo "$COMMIT" > "$DEST.tmp/COMMIT"
chown -R root:root "$DEST.tmp"; chmod -R a+rX "$DEST.tmp"
rm -rf "$DEST"; mv "$DEST.tmp" "$DEST"
ln -sfn "$DEST" "$APP/current.new" && mv -Tf "$APP/current.new" "$APP/current"
systemctl enable orbit-e2e-app >/dev/null 2>&1 || true
systemctl restart orbit-e2e-app
for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:3000/health 2>/dev/null | grep -q "\"commit\":\"$COMMIT\""; then echo "deployed $COMMIT"; exit 0; fi
  sleep 1
done
echo "ERROR app did not report commit $COMMIT"; exit 1
EOF
chmod 755 /usr/local/bin/orbit-e2e-deploy

echo "== 3) Jenkins"
id jenkins >/dev/null 2>&1 || useradd -r -m -d "$JHOME" -s /bin/bash jenkins
install -d -m 755 /opt/jenkins
if [ ! -f /opt/jenkins/jenkins.war ]; then
  curl -fsSL -o /tmp/jenkins.war https://get.jenkins.io/war-stable/latest/jenkins.war
  curl -fsSL -o /tmp/jenkins.war.sha256 https://get.jenkins.io/war-stable/latest/jenkins.war.sha256
  echo "$(awk '{print $1}' /tmp/jenkins.war.sha256)  /tmp/jenkins.war" | sha256sum -c -
  mv /tmp/jenkins.war /opt/jenkins/jenkins.war
fi
cat > /etc/systemd/system/jenkins.service <<EOF
[Unit]
Description=Jenkins (127.0.0.1 only)
After=network-online.target

[Service]
User=jenkins
Environment=JENKINS_HOME=$JHOME
ExecStartPre=+/usr/bin/install -d -m 700 -o jenkins -g jenkins $JHOME/tmp
# /tmp 는 tmpfs(약 450MB) — Jenkins 가 임시 공간 1GB 미만이면 작업 칸을 오프라인으로 돌리므로 디스크로
ExecStart=/usr/bin/java -Xmx384m -Djava.awt.headless=true -Djava.io.tmpdir=$JHOME/tmp -jar /opt/jenkins/jenkins.war --httpListenAddress=127.0.0.1 --httpPort=8080
Restart=on-failure
SuccessExitStatus=143

[Install]
WantedBy=multi-user.target
EOF
echo 'jenkins ALL=(root) NOPASSWD: /usr/local/bin/orbit-e2e-deploy' > /etc/sudoers.d/90-orbit-e2e-deploy
chmod 440 /etc/sudoers.d/90-orbit-e2e-deploy; visudo -cf /etc/sudoers.d/90-orbit-e2e-deploy

# 배포 열쇠 + GitHub 호스트 키(공개 지문으로 확인)
install -d -m 700 -o jenkins -g jenkins "$JHOME/.ssh"
[ -f "$JHOME/.ssh/id_ed25519" ] || sudo -u jenkins ssh-keygen -q -t ed25519 -N "" -C "orbit-e2e-jenkins-deploy" -f "$JHOME/.ssh/id_ed25519"
ssh-keyscan -t ed25519 github.com 2>/dev/null > /tmp/gh.keys
FP="$(ssh-keygen -lf /tmp/gh.keys | awk '{print $2}')"
[ "$FP" = "SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU" ] || { echo "ERROR github host key mismatch: $FP"; exit 1; }
install -m 644 -o jenkins -g jenkins /tmp/gh.keys "$JHOME/.ssh/known_hosts"

install -d -m 755 -o jenkins -g jenkins "$JHOME/jobs/orbit-e2e-deploy"
cat > "$JHOME/jobs/orbit-e2e-deploy/config.xml" <<EOF
<?xml version='1.1' encoding='UTF-8'?>
<project>
  <description>orbit-e2e 시범 앱 배포 - Orbit 이 적용된 배포 카드로만 부른다</description>
  <keepDependencies>false</keepDependencies>
  <properties>
    <hudson.model.ParametersDefinitionProperty>
      <parameterDefinitions>
        <hudson.model.StringParameterDefinition>
          <name>ORBIT_DEPLOYMENT_ID</name>
          <defaultValue></defaultValue>
          <trim>true</trim>
        </hudson.model.StringParameterDefinition>
        <hudson.model.StringParameterDefinition>
          <name>ORBIT_COMMIT</name>
          <defaultValue></defaultValue>
          <trim>true</trim>
        </hudson.model.StringParameterDefinition>
      </parameterDefinitions>
    </hudson.model.ParametersDefinitionProperty>
  </properties>
  <scm class="hudson.plugins.git.GitSCM">
    <configVersion>2</configVersion>
    <userRemoteConfigs>
      <hudson.plugins.git.UserRemoteConfig>
        <url>$REPO_SSH</url>
      </hudson.plugins.git.UserRemoteConfig>
    </userRemoteConfigs>
    <branches>
      <hudson.plugins.git.BranchSpec>
        <name>\${ORBIT_COMMIT}</name>
      </hudson.plugins.git.BranchSpec>
    </branches>
    <doGenerateSubmoduleConfigurations>false</doGenerateSubmoduleConfigurations>
    <submoduleCfg class="empty-list"/>
    <extensions/>
  </scm>
  <canRoam>true</canRoam>
  <disabled>false</disabled>
  <blockBuildWhenDownstreamBuilding>false</blockBuildWhenDownstreamBuilding>
  <blockBuildWhenUpstreamBuilding>false</blockBuildWhenUpstreamBuilding>
  <triggers/>
  <concurrentBuild>false</concurrentBuild>
  <builders>
    <hudson.tasks.Shell>
      <command>set -eu
case "\$ORBIT_COMMIT" in *[!0-9a-f]*|"") echo "ERROR bad commit"; exit 1;; esac
test \${#ORBIT_COMMIT} -eq 40
test "\$(git rev-parse HEAD)" = "\$ORBIT_COMMIT"
node --test
sudo -n /usr/local/bin/orbit-e2e-deploy "\$WORKSPACE" "\$ORBIT_COMMIT"
printf '{"commit":"%s","deployment":"%s"}\n' "\$ORBIT_COMMIT" "\$ORBIT_DEPLOYMENT_ID" &gt; deploy-result.json</command>
    </hudson.tasks.Shell>
  </builders>
  <publishers>
    <hudson.tasks.ArtifactArchiver>
      <artifacts>deploy-result.json</artifacts>
      <allowEmptyArchive>false</allowEmptyArchive>
      <onlyIfSuccessful>true</onlyIfSuccessful>
      <fingerprint>false</fingerprint>
      <defaultExcludes>true</defaultExcludes>
      <caseSensitive>true</caseSensitive>
      <followSymlinks>false</followSymlinks>
    </hudson.tasks.ArtifactArchiver>
  </publishers>
  <buildWrappers/>
</project>
EOF
# Jenkins 주소 = Orbit 배포 대상 주소(터널 너머 원격 loopback, Host 머리도 이 값). 없으면 CLI 가 403 으로 거절한다
cat > "$JHOME/jenkins.model.JenkinsLocationConfiguration.xml" <<'EOF'
<?xml version='1.1' encoding='UTF-8'?>
<jenkins.model.JenkinsLocationConfiguration>
  <jenkinsUrl>http://127.0.0.1:8080/</jenkinsUrl>
</jenkins.model.JenkinsLocationConfiguration>
EOF

# install -d 는 마지막 폴더만 -o 를 받는다 → jobs/ 가 root 소유면 Jenkins 가 "builds 폴더를 못 만든다"며 시작을 멈춘다
chown -R jenkins:jenkins "$JHOME"

systemctl daemon-reload
systemctl enable jenkins >/dev/null
systemctl restart jenkins
echo "Jenkins 기동 대기"
up=0
for i in $(seq 1 120); do
  if [ -f "$JHOME/secrets/initialAdminPassword" ] && curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/login | grep -qE '^(200|403)$'; then up=1; break; fi
  sleep 2
done
[ "$up" = 1 ] || { echo "ERROR Jenkins 가 4분 안에 뜨지 않음"; journalctl -u jenkins --no-pager -o cat | grep -E "SEVERE" | tail -5; exit 1; }

# git 플러그인 — 처음 설정 마법사가 만든 임시 admin 으로 CLI 설치(비밀번호는 서버 파일에서 바로 읽고 화면에 안 냄)
if [ ! -d "$JHOME/plugins/git" ]; then
  curl -fsS -o /tmp/jenkins-cli.jar http://127.0.0.1:8080/jnlpJars/jenkins-cli.jar
  java -jar /tmp/jenkins-cli.jar -s http://127.0.0.1:8080/ -auth "admin:$(cat "$JHOME/secrets/initialAdminPassword")" install-plugin git -deploy
  systemctl restart jenkins
fi

echo "== 4) 배포 열쇠(공개 열쇠)"
cat "$JHOME/.ssh/id_ed25519.pub"
echo "BOOTSTRAP_DONE"
