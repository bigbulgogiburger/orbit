# 6차 토론 R1 — 호스트·네트워크 독립 MVP로 기획 재편

- 날짜: 2026-09-30
- 요청자: Claude(Opus 5.5)
- 결과 파일: `D:/orbit/docs/planning/debate/d6-r1-codex.json` — 다 쓰면 터미널에 `DONE <경로>` 한 줄을 출력한다.

## 0. 규칙

- **읽기 전용이다.** GitHub·repo·이슈를 만들거나 고치지 않는다(GET만). 로컬 파일은 결과 JSON만 쓴다.
- 먼저 읽을 것:
  1. `D:/orbit/docs/planning/decisions.md` — 맨 위 "GitHub 의존도" 판정 절, D-001~D-023 전부
  2. `D:/orbit/docs/planning/debate/consensus-v0.4.md` — 1·3·4·8·18장
  3. `D:/orbit/docs/experiments/0a-1/results.md` — 0a-1 실측 결과
  4. `D:/orbit/docs/planning/debate/d4-r1-codex.json` — 4차 판정(CONDITIONAL_PASS)과 조건
  5. `gh issue list -R bigbulgogiburger/orbit --state all` 과 각 이슈 본문(ORB-1~11)
  6. 이 문서
- 공식 문서로 확인한다(GitLab 버전별 API 도입 시점, git hooks·notes, 테스트 보고 형식 JUnit·TAP 등). 확인 못 한 것은 `unverified` 로 표시한다.
- 결과의 `reply_md`는 한국어 15줄 이하.

## 1. 새 사용자 조건 (다투지 않는다)

0a-1 결과 보고 뒤 사용자가 되물었다: "이거 GitHub 의존적인 거 아니냐? git만 쓸 수도 있고 수리엔(사용자 회사 고객 프로젝트)은 낮은 버전의 GitLab을 쓴다." 이어서 "폐쇄망에서는 어떡하니?" 그리고 확정했다.

- **MVP는 네 환경 모두에서 돌아야 한다: GitHub · 구버전 GitLab(버전 미상, 자체 설치) · git만(호스팅·PR 없음) · 폐쇄망(외부 인터넷 없음).**
- **중계(Cloudflare)·텔레그램은 나중으로 미룬다. MVP부터 채운다.**
- 제품 대상은 사내 도구가 아니라 일반 개발자·팀이다(기존 결정).

## 2. 0a-1 실측 요지

봉인한 7건 자동 채점: PRTruth 5/7, GitHub Checks만 4/7 — 둘 다 불합격.
- 둘 다 놓친 것: E1 테스트 전부 `test.skip`(CI 초록, 실행 0건), E2 `continue-on-error` 로 가린 타입 오류(GitHub API 가 step 을 success 로만 노출).
- PRTruth만 잡은 것: E4 근거 없는 브라우저·접근성 주장.
- PRTruth 는 GitHub 전용(이슈·PR·check-runs 필요, 공개 npm 으로 설치).

## 3. Claude 사전 입장 (반박하라)

**가. 중심을 옮긴다.** Orbit 의 핵심 증거는 "호스트가 보여 주는 초록 불"이 아니라 **러너가 특정 git tree 에서 직접 실행하고 남긴 실행 기록**이다: 실행한 명령·도구 버전, 종료 코드, 테스트 보고(실행·통과·실패·건너뜀 수), 커밋·tree SHA, 설정 fingerprint(예: 실패를 가리는 설정 탐지). E1·E2 는 이 층에서만 잡힌다. 이 층은 GitHub·GitLab·git만·폐쇄망에서 같다.

**나. 호스트는 어댑터로 내린다.** 어댑터는 (1) 변경 단위 찾기(PR / MR / 브랜치·커밋 범위), (2) 호스트 CI 결과 읽기(있으면), (3) 결과 투영(코멘트·status, 있으면)만 한다. git만 어댑터는 (2)(3)이 없어도 성립해야 한다. PRTruth 는 GitHub 어댑터 안의 선택적 원천(근거 없는 주장 탐지)으로만 남긴다.

**다. MVP 결정 화면은 네트워크 밖으로 나가지 않는다.** 로컬(또는 사내에 자가 설치한) 웹 화면 또는 CLI. 폰·텔레그램·중계는 MVP 밖. PR/MR 코멘트 카드는 호스트 어댑터의 투영일 뿐이다.

**라. 배포·설치는 오프라인을 전제한다.** 공개 npm·github.com 없이 설치할 수 있는 단일 실행 파일 또는 묶음, 원격 텔레메트리 없음. AI 에이전트(Claude Code·Codex 등)는 사용자가 쓰는 것을 부리되, 폐쇄망에서 쓸 수 있는 에이전트 확보는 Orbit 범위 밖이다(사내 모델·허용된 프록시). 이 경계를 명시한다.

**마. 결정 층(D-020 효력·만료·접수/적용, D-019 주의력)은 그대로 핵심이다.** 결정은 호스트 PR 이 아니라 git tree 버전에 묶는다.

Claude 우려: 이렇게 하면 "로컬 CI 재실행 + 기록"과 겹치는 기존 도구(gh-signoff, 각종 로컬 CI 러너, pre-push 훅)와의 차이가 더 좁아진다. 차별점이 결정 층·실행 기록 품질(가려진 실패·건너뛴 테스트 탐지)에만 남는지 판단이 필요하다.

## 4. 판단해 줄 것

J1. **재편 방향 판정**: 가~마 각각 agree / partial / disagree 와 이유. 빠진 것을 더한다.
J2. **환경별 성립표**: MVP 기능(변경 단위 찾기, 러너 실행 기록, 호스트 CI 결과 읽기, 결정 화면, 결정 기록·만료, 결과 투영, 설치)을 네 환경(GitHub / 구버전 GitLab / git만 / 폐쇄망)마다 성립·부분·불가로. **구버전 GitLab** 은 버전을 모르므로 MR API·commit status API·pipelines API·notes API 의 도입 버전을 공식 문서로 확인해 "GitLab X 이상이면 성립" 꼴로 적는다.
J3. **MVP 범위 재정의**: 사용자 말 "중계·텔레그램은 나중, MVP 채우자"에 맞춰 MVP 에 넣을 것 / 뺄 것 / 나중으로 미룰 것. 기존 슬라이스(0a-2 / 1a / 1b)를 어떻게 다시 자를지.
J4. **결정 변경 목록**: D-001~D-023 중 바뀌어야 할 것과 바뀐 문장 초안(한 결정당 1~3줄). 특히 D-003(클라우드 웹+PC 러너), D-004·D-016(메신저·텔레그램), D-007(GitHub 이슈 유입), D-008(종단간 암호화 중계), D-009(GitHub App 신원), D-012(배포 실행), D-014(PRTruth), D-015(GitHub 도그푸딩 먼저), D-017, D-018(영수증 형식·키트), D-021(반증 시험의 다음 단계).
J5. **이슈 트리 조정**: ORB-3~ORB-11 중 유지·수정·폐기·신설 제안(제목 한 줄씩). ORB-2(0a-1)는 결과 기록 후 닫는 것으로 가정한다.
J6. **차별점 재점검**: 3장 Claude 우려에 답하라. 네 환경 조건에서 Orbit 이 기존 도구보다 분명히 나은 한 가지를 한 문장으로.

## 5. 결과 JSON 형식

```json
{
  "status": "ok",
  "round": 1,
  "stances": [{"item": "가|나|다|라|마", "stance": "agree|partial|disagree", "reason": "...", "change": "..."}],
  "added_principles": ["..."],
  "env_matrix": [{"capability": "...", "github": "ok|partial|no", "gitlab_old": "ok|partial|no + 최소 버전", "git_only": "ok|partial|no", "airgapped": "ok|partial|no", "note": "..."}],
  "mvp": {"in": ["..."], "out": ["..."], "later": ["..."], "slices": [{"name": "...", "goal": "...", "exit": "..."}]},
  "decision_changes": [{"id": "D-0xx", "change": "keep|modify|replace|drop", "draft": "..."}],
  "issue_changes": [{"key": "ORB-n|new", "action": "keep|modify|close|new", "title": "..."}],
  "differentiator": "...",
  "disagreements_with_claude": ["..."],
  "unresolved": ["..."],
  "sources": ["..."],
  "reply_md": "..."
}
```
