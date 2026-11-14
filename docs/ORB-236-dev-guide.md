# ORB-236 — 새 일감을 연결된 트래커(Jira·GitHub·GitLab)에도 만들기

## 요구
2026-11-15 맥 종단 시험 7단계(사용자): "이슈는 지라에다 만들거나, 연결이 안 되어 있으면 자체적으로 만들어질 거다". 지금 트래커 연결은 가져오기만 해서, 관측이 잡은 에러는 늘 Orbit 일감만 되고 Jira 에는 아무것도 생기지 않는다. D-007(2026-09-29) 원래 결정은 "진행과 결과를 트래커에 남긴다 · 트래커에는 요약과 링크만" — 쓰기 방향이 빠진 채 구현됐다.

## 결정 (무인 — 이슈 본문 권장안, `(unattended)`)
1. **스위치**: 트래커 연결마다 `exportNew`(기본 꺼짐). 켜고 끄기는 전체 owner(`PATCH /api/trackers/:id {version, exportNew}`, 프로젝트 owner 는 403). 바뀌면 감사 `tracker.update` 에 `exportNew`. JQL 로만 붙인 Jira 는 어느 프로젝트에 만들지 몰라 켤 수 없다.
2. **무엇을 보내나**: 관측 에러 일감(새 사건)과 만들기 대화 "맡기기"로 만든 일감만. 트래커에서 가져온 일감·하트비트·SLA·손 입력 일감은 보내지 않는다. 모듈끼리 import 하지 않게 `core/hooks.ts` 에 `registerWorkExporter`/`exportNewWork` 를 두고 관측(`observe/group.ts collect`)·만들기 대화(`web/api/clarify.ts`)가 일감을 만든 덩어리 안에서 부른다.
3. **글**: 요약과 Orbit 링크만 — 종류·우선순위·만든 곳·처음 만든 때·`Orbit 일감 <id> — #/work/<id>` 표시, 그리고 이 PC 의 Orbit 주소를 알면(daemon.json 의 127.0.0.1·localhost 주소) 눌러지는 전체 링크 `http://127.0.0.1:<port>/#/work/<id>` 와 'Orbit 을 띄운 PC 에서만 열려요' 안내(Jira 는 link mark). 주소를 모르거나 이 PC 밖 주소면 링크를 지어내지 않는다(Codex r4). 로그 조각·일감 본문은 보내지 않고, 관측 에러는 제목도 로그 문장 대신 `Orbit 관측 에러 — <원천 이름>`. 만들기 대화 일감은 사람이 확인한 제목. 보내기 전에 비밀 값·토큰 모양을 줄마다 한 번 더 가린다.
4. **응답 주소**: http(s)·비밀이 비치지 않음·그 트래커 출처(GitLab 기준 주소·`https://github.com`·Jira 사이트)일 때만 남기고 아니면 버린다(키는 남음, Codex r1).
5. **쓰기 경로(고정 하나씩)**: Jira `POST /rest/api/3/issue`(이슈 종류 Task, 본문 ADF 문단) — `jiraRequest` 의 읽기 목록 밖 쓰기는 이것 하나만, GitHub `POST repos/<repo>/issues`(금고 토큰) 또는 `gh issue create --body-file -`(gh 방식), GitLab `POST /api/v4/projects/<path>/issues`. 인증은 가져오기와 같은 금고·환경변수.
6. **흐름**: 덩어리 안에서 `tracker_exports` 에 pending 한 줄(되돌려지면 같이 사라짐) → `afterCommit` 뒤 앱마다 한 줄로 보냄(pending → sending → created|failed|unknown). 4xx·보내기 전 거절 = 못 만듦(failed), 연결 끊김·5xx·응답 모양 오류 = 만들었는지 모름(unknown) — 중복을 막으려고 자동으로 다시 보내지 않는다. 데몬 시작 때 sending 은 unknown, pending 은 이어서 보낸다. 대기 줄은 넣은 순서(rowid)대로. 스위치를 끄면 그 순간 대기 줄을 "못 보냄"으로 바꾸고, 인증을 읽은 뒤 바깥 요청 바로 앞(사이에 기다림 없음)에서 트래커·스위치를 다시 보고, 그 사이 트래커 판(설정·비밀)이 바뀌었으면 옛 설정으로 보내지 않고 대기 줄로 되돌려 새로 읽는다(한 줄에 3번까지, Codex r1·r2·r3). "못 만듦"은 분명히 안 만들어진 경우만 — 보내기 전 거절·평문 http 막힘·넘김 응답·4xx·요청 전 종료 신호. 201 뒤 본문 끊김·연결 끊김·시간 초과·5xx·응답 모양 오류는 "모름"(Codex r2). 트래커를 떼면 아직 안 보낸 것은 failed, 보낸 기록은 남긴다(키·주소가 일감에 남게).
7. **같은 사건 재발**: 관측은 같은 지문이면 같은 Orbit 일감을 고칠 뿐이라 새 이슈를 만들지 않는다. 내보낸 이슈는 다음 가져오기에서 일감으로 다시 들이지 않는다(`applyIssue` → `isExported`: 같은 프로젝트·같은 바깥 대상(`target_key` — GitHub·GitLab 은 sourceKey, Jira 는 사이트 origin: 이슈 id 가 사이트 전체에서 하나라 같은 사이트를 프로젝트 키·JQL 로 함께 붙여도 같다, Codex r4) 기준이라 트래커를 뗐다 다시 붙여도 같다(Codex r3) — 기록된 번호, 또는 본문의 `Orbit 일감: <id> — Orbit 화면 #/work/<id>` 표시가 이 트래커로 보내는 중·보낸·모름인 일감을 가리킬 때 — 만들기 응답이 오기 전에 가져오기가 돌아도 중복이 안 생기게, Codex r1). 다른 일감을 가리키는 표시는 막지 않는다.
8. **실패 표시**: Orbit 일감은 늘 만들어진다. 일감 화면(Orbit 일감)에 "만듦 · 키 + 트래커에서 보기"·"못 만듦 — 이유"·"만들었는지 모름 — 이유", 실패·모름이면 경고 알림(`tracker.export`, `#/work/<id>`).
9. **문서**: 명세 §5.4 트래커 어댑터 Jira 줄 "댓글·상태 쓰기 0" → "읽기 GET 과 스위치를 켠 연결의 새 이슈 만들기 하나 — 댓글·상태 쓰기 0" 과 ORB-236 줄(근거 D-007). README·`orbit doctor` 전송 대상 설명도 함께. **공개 경계표(`docs/data-boundary/boundary-table.md`)는 고치지 않았다 — "트래커 이슈 만들기"가 바깥으로 나가는 곳에 늘어나는지 사용자 확인 필요.**

## 손댄 파일
- `src/core/hooks.ts`(내보내기 등록부) · `src/observe/group.ts`·`src/web/api/clarify.ts`(부르기 한 줄씩)
- `src/tracker/export.ts`(새) · `tracker.ts`(이주 단계·`exportNew`·가져오기 건너뜀·일감 정보 `exports`·등록) · `jira.ts`(`createJiraIssue`, 쓰기 경로 하나) · `github-rest.ts`(`githubCreate`) · `github.ts`(`createIssueGh`) · `gitlab.ts`(`createGitLabIssue`) · `types.ts`(`WriteOutcome`) · `src/web/api/tracker.ts`(스위치 전체 owner) · `src/cli/doctor.ts`(전송 대상 설명)
- 화면: `ui/src/lib/tracker-export.ts`(새) · `ui/src/pages/trackers.tsx`(`ExportSwitch`·`TrackerExports`) · `ui/src/pages/work.tsx` + 다시 빌드한 `web/`
- 문서: `docs/planning/spec-v0.6.md` §5.4 · `README.md` · `.claude/docs/reference/architecture.md`
- 시험: `test/tracker/orb236-export.test.ts`(16) · `test/tracker/api.test.ts`(+1) · `test/web/orb236-ui.test.ts`(3)

## DoD
- [x] 스위치를 켠 Jira(모의 서버)에서 관측 에러 일감이 생기면 Jira 이슈가 하나 생기고 일감에 키·링크(같은 사건 재발은 다시 안 보냄, 내보낸 이슈는 다시 안 들여옴)
- [x] 스위치가 꺼져 있거나 트래커가 없으면 Orbit 일감만 — 바깥 요청 0
- [x] 쓰기 실패해도 Orbit 일감은 생기고 이유·알림이 보임(4xx 못 만듦, 5xx 모름·다시 안 보냄)
- [x] 보낸 글에 로그 조각·비밀 값·개인정보·인증 값 없음(시험), 제목 속 토큰 가림
- [x] GitLab·GitHub(금고 토큰) 쓰기 경로, 데몬 재시작 복구, 전체 owner 만 스위치
- [x] (Codex r1) 끈 뒤 대기 일감 안 보냄 · 응답 전 가져오기에서 중복 없음 · 응답 주소의 비밀·다른 출처 버림
- [x] (Codex r2) 금고를 읽는 사이 끄면 안 보냄 · GitLab 201 뒤 본문 끊김은 모름(다시 안 보냄)
- [x] (Codex r3) 금고를 읽는 사이 평문 http 허용을 끄면 옛 설정으로 안 보냄 · 트래커를 뗐다 다시 붙여도 내보낸 이슈 안 들임(다른 프로젝트는 들임)
- [x] (Codex r4) 같은 Jira 사이트를 프로젝트 키·JQL 로 함께 붙여도 JQL 연결이 내보낸 이슈를 안 들임 · Orbit 링크는 이 PC 의 Orbit 전체 주소(Jira 는 눌러지는 링크), 주소를 모르면 지어내지 않음
- [x] (Codex r5) 보내기 줄이 끝나는 순간 들어온 일감도 보낸다(반복 끝 판단과 running 지우기를 같은 동기 구간에서)
- [ ] 전량 게이트 — 지휘자 'ORB-236 차례' 때
- [ ] (사람) 실제 Jira 로 확인 — 사람이 토큰을 넣은 뒤(그 전엔 모의 서버 시험)
- [ ] (사람) 공개 경계표에 "트래커 이슈 만들기" 반영 여부 결정

## 묶음 1 에서 더 고친 것
- 전량 게이트의 바깥 주소 시험(`test/build/egress.test.ts`)이 트래커 파일 세 곳의 `github.com` 글자(만든 이슈 링크·gh 출력 모양)를 모르는 호스트로 잡았다. 시험은 그대로 두고, 그 글자를 접속하지 않는 한 파일 `src/tracker/web-links.ts` 로 모았다 — 그 파일만 `WEB_LINK_HOSTS` 로 빼 주고, 그 파일은 네트워크·자식 프로세스·다른 모듈을 쓰지 않는지 새 시험이 본다.
