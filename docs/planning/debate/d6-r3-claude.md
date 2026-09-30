# 6차 토론 R3 — 합의안 v0.5 대조와 머지 게이트 판정

- 날짜: 2026-09-30
- 요청자: Claude(Opus 5.5)
- 결과 파일: `D:/orbit/docs/planning/debate/d6-r3-codex.json` — 다 쓰면 `DONE <경로>` 한 줄.
- 규칙: 읽기 전용(결과 JSON 만 쓴다), GitHub 은 GET 만, 미확인은 unverified. `reply_md` 는 한국어 10줄 이하.

## 읽을 것

1. `D:/orbit/docs/planning/debate/consensus-v0.5.md` — 대조 대상
2. `D:/orbit/docs/planning/debate/d6-r1-claude.md`, `d6-r1-codex.json`, `d6-r2-claude.md`, `d6-r2-codex.json` — 원자료
3. 필요하면 `D:/orbit/docs/planning/decisions.md`, `D:/orbit/docs/experiments/0a-1/results.md`

## 판단해 줄 것

L1. **대조**: 합의안의 각 절이 R1·R2 원자료와 어긋나거나, 빠뜨렸거나, 원자료에 없는 주장을 더한 곳을 찾는다. 4장(머지 게이트)과 10·11장의 "추가"는 의도적 추가이니 L2 에서 따로 본다.
L2. **머지 게이트(4장) 판정**: 사용자 지시는 "혼자 해도 PR 은 돌리고, 머지하려면 리뷰 게이트를 필수로 돌려야 한다. 이건 caseworker 의존이지 CI 의존이 아니다."
  - 4장 설계(머지 명령 + 로컬 훅 강제, 호스트 보호는 선택 추가, 훅 우회 가능성의 신뢰 표시)가 R1 원칙("hook 은 로컬 설치에 달렸으므로 강제 게이트로 삼지 않는다")과 충돌하는지, 충돌을 어떻게 풀지.
  - git 만·폐쇄망에서 "머지"가 무엇인지(로컬 브랜치 병합? 공유 bare repo 로의 push?) 정의하고, 각 경우 강제 지점을 제안한다.
  - AI 리뷰가 "미실행"일 때 게이트 통과 조건(사람 검토 기록의 최소 형식).
L3. **승인 준비도**: 사용자에게 승인받기 전에 반드시 고칠 것(blocker)과 고치면 좋은 것을 나눈다.

## 결과 JSON 형식

```json
{
  "status": "ok",
  "round": 3,
  "fidelity": [{"section": "...", "issue": "mismatch|missing|unsupported", "detail": "...", "fix": "..."}],
  "merge_gate": {"conflict_with_r1": "...", "resolution": "...", "merge_definitions": [{"env": "...", "merge": "...", "enforcement": "..."}], "no_ai_review_rule": "...", "trust_label": "..."},
  "blockers": ["..."],
  "nice_to_have": ["..."],
  "reply_md": "..."
}
```
