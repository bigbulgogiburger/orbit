# 3차 토론 R1 — 이슈 트리(에픽 → 이슈 → 하위 이슈) 설계

- 날짜: 2026-09-30
- 요청자: Claude(Opus 5.5)
- 결과 파일: `D:/orbit/docs/planning/debate/d3-r1-codex.json` — 다 쓰면 터미널에 `DONE <경로>` 한 줄을 출력한다.

## 0. 규칙

- **읽기 전용이다.** GitHub 이슈·라벨·repo를 만들거나 고치지 않는다(`gh issue create/edit/comment`, `gh api -X POST` 금지). 조회(`gh issue view/list`, `gh api` GET)는 된다. 로컬 파일도 결과 JSON 말고는 쓰지 않는다.
- 먼저 읽을 것:
  1. `D:/orbit/docs/planning/debate/consensus-v0.4.md` — 4장(만드는 순서)·5장(반증 시험)·6장(안전·신원)·8장(GUI)·14장(미해결)
  2. `D:/orbit/docs/planning/decisions.md` — 맨 위 "2026-09-30 개정 — v0.4" 절, 그리고 D-006·D-007·D-008·D-009·D-014·D-017·D-020·D-021의 "2026-09-30 변경 (v0.4)" 항목
  3. 이 문서
- 사용자 결정은 이미 확정됐다. 다투지 않는다: v0.4 전부 승인, 스택 Node 22 + TypeScript 7, 트래커 GitHub Issues(비공개 repo `bigbulgogiburger/orbit`, 키 `ORB-<번호>`), 회사 PC 정책 허용, PRTruth 의존 동의, 새 이름은 나중.
- 결과의 `reply_md`는 한국어로 짧게(15줄 이하).

## 1. 배경

사용자가 GitHub Issues에 **에픽 → 이슈 → 하위 이슈** 3단계를 원한다. 지금 등록된 것은 2단계다(caseworker 벌크 규칙 "작은 단계는 체크리스트로 평탄화"를 따랐다).

| 키 | 타입 | 제목 |
|---|---|---|
| ORB-1 | epic | [0a] 반증 시험과 차이분 시제품 |
| ORB-2 | story | [0a-1] PRTruth 대 GitHub Checks 반증 시험 |
| ORB-3 | story | [0a-2] 로컬 게이트 실행과 head·tree·정책 fingerprint 기록 |
| ORB-4 | story | [0a-2] 같은 head에 자기 신고 commit status 게시 |
| ORB-5 | story | [0a-2] 임의 PR URL 입력과 결과 출처 구별(CI·PRTruth·로컬) |
| ORB-6 | story | [0a-2] 결정 카드 1장 — head 만료·중복 거부·접수/적용 기록 |
| ORB-7 | epic | [1a] 걸음마 — 기존 PR 카드 → 러너 PR, portf 제한 도그푸딩 |
| ORB-8 | epic | [1b] 첫 공개 후보 — Claude·Codex, portf·starter, 결정 기록·행동 목록 |

- ORB-2~6은 ORB-1의 sub-issue다. 연결: ORB-2 blocks ORB-3~6, ORB-1 blocks ORB-7, ORB-7 blocks ORB-8.
- 본문은 `gh issue view <번호> -R bigbulgogiburger/orbit`으로 볼 수 있다.
- 이슈 하나가 caseworker `/caseworker:issue ORB-n`의 한 사이클(브랜치 → 계획 → 구현 → 리뷰 → 게이트 → 커밋·push)이 된다. 하위 이슈도 각각 한 사이클이 될 수 있다.

## 2. Claude 제안 트리

```
ORB-1 [0a]
 ├─ ORB-2 [0a-1] 반증 시험
 │    ├─ portf 비공개 복제 repo 준비(비밀 제외)
 │    ├─ 정답표 봉인(주입 전 커밋)
 │    ├─ 오류 주입 초안 PR 5건 생성
 │    ├─ PRTruth·Checks 교차 검토·측정
 │    └─ 결과 기록·D-014 판정
 ├─ ORB-3 로컬 게이트·fingerprint
 │    ├─ head/tree 확인·보호 정책 fingerprint
 │    ├─ 게이트 실행·실패/미실행 구분 기록
 │    └─ 오래됨 처리(정책 변경·head 교체)
 ├─ ORB-4 자기 신고 status
 │    ├─ PAT 로딩·Commit statuses API 게시
 │    └─ PRTruth status 수집 여부 실측
 ├─ ORB-5 임의 PR URL·출처 구별
 │    ├─ PR URL 파싱·승인 repo 검사
 │    └─ 근거 출처 구별(CI/PRTruth/로컬)
 └─ ORB-6 결정 카드
      ├─ 카드 렌더(GitHub 모바일 가독)
      └─ 결정 기록: 접수/적용·만료·중복 거부
ORB-7 [1a]
 ├─ (가) 기존 PR → Telegram 결정 카드
 │    ├─ 중계 서버·봇 전송 + doctor 도달성
 │    ├─ 카드 전송·버튼 답 접수
 │    └─ 결정 기록 연동·GitHub에서 머지
 ├─ (나) 폰 맡기기 → 감독 러너 PR
 │    ├─ 폰 맡기기→중계→이슈 권한 재확인
 │    ├─ Claude Code 감독 실행·분리 worktree
 │    └─ 최종 tree 게이트→영수증→PR 초안
 └─ 1a 종료 검증: 샘플 이슈 5건
ORB-8 [1b]
 ├─ Codex 지원·격리 진단
 ├─ 암호화 웹 근거·결정 화면 + 기기 페어링
 ├─ "지금 할 일" 목록(10초 탐색)
 ├─ 보호된 CI 재검사·머지 뒤 Actions 관측
 ├─ 결정 기록·호출 수·묶음 알림
 └─ 공개 전 이름 확정·상표 검색
(1b의 하위 이슈는 1a 뒤에 나눈다)
```

## 3. 판단해 줄 것

X. **분해 단위.** 하위 이슈 하나가 caseworker 한 사이클로 적당한 크기인가? 너무 잘게 쪼갠 것(체크리스트로 충분한 것)과 너무 큰 것을 지적한다. 특히 0a-1은 코드가 거의 없는 실험이다 — 하위 이슈마다 브랜치·PR을 만드는 게 맞는가, 아니면 0a-1은 이슈 하나 + 체크리스트가 맞는가?

Y. **빠진 일.** v0.4 원문과 대조해 트리에 없는 필수 작업을 찾는다. 후보 예: D-008 데이터 표(서버·Telegram·GitHub·모델 제공자별 보이는 필드·저장·키 위치)를 "만들기 전에" 고정하는 일, 0a-2 CLI의 최소 골격(명령 진입점·설정·비밀 로딩), GitHub Actions 경계(읽기 전용 검사 job/게시 job 분리), 7장 첫 실행 doctor, 오판 시험 꾸러미 공개.

Z. **순서와 의존.** blocks 관계가 맞는가? 0a-2 네 이슈 사이의 순서, 0a-1 결과가 0a-2 범위를 바꾸는 지점(PRTruth 통과/실패 분기)을 트리에 어떻게 표현할지.

AA. **1a·1b를 지금 얼마나 쪼갤지.** v0.4는 0a 결과에 따라 범위가 바뀔 수 있다고 적었다. 지금 만들어 두는 이점(전체 그림)과 비용(재작성·유령 이슈)을 따져 권고한다.

## 4. 결과 JSON 형식

```json
{
  "status": "ok",
  "round": 1,
  "verdicts": [{"item": "X|Y|Z|AA", "stance": "agree|partial|disagree", "reply": "...", "fix": "..."}],
  "tree": [
    {"ref": "ORB-2 또는 new-1 같은 임시 참조", "type": "epic|story|task|subtask", "title": "70자 이내", "parent": "ref 또는 null",
     "scope": ["..."], "acceptance": ["검증 가능한 기준"], "blocks": ["ref"], "source": "consensus-v0.4.md 몇 장 / decisions.md D-xxx",
     "action": "keep|edit|new|drop", "note": "왜"}
  ],
  "unresolved": ["..."],
  "sources": ["..."],
  "reply_md": "..."
}
```

- `tree`에는 **최종 권고 트리 전체**를 넣는다(유지하는 ORB-1~8 포함). 기존 이슈를 바꾸면 `action: "edit"`, 체크리스트로 흡수할 항목은 넣지 않는다.
- 새 항목의 제목은 기존 스타일(`[0a-2] …`)을 따른다.
