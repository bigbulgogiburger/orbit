# ORB-220 개발 가이드 — 서버 지문: 아는 지문을 넣으면 기계가 대조해 바로 저장

## 요구
- 관측 원천(SSH) 만들기 창에 "알고 있는 서버 지문(선택)" 칸. 넣으면 Orbit 이 받은 지문과 **기계가 비교** — 같으면 추가 클릭 없이 확인된 지문으로 저장, 다르면 저장하지 않고 이유를 보여 준다(HOLD).
- 비워 두면 지금 보장 그대로(사람이 확인해야만 저장) — 다만 원천 저장 직후 지문을 바로 받아 보여 준다("서버 지문 보기" 클릭 없이).
- 대조할 값을 구하는 법 한 줄 안내(서버 관리자 · `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` · 클라우드 콘솔 시스템 로그).
- SSH 별칭 원천 등 다른 규칙은 그대로.

## 범위 밖
- 원천 카드의 수동 "서버 지문 보기"에 아는 지문 칸 더하기(이번엔 만들기 창만).
- 지문을 원천에 "기대값" 으로 저장해 두기(대조는 한 번, 저장하지 않음).
- ed25519 밖의 키 종류.

## 설계
- `src/observe/transport.ts` `scanHost(app, id, personId, expected?)`
  - `expected` 가 있으면 `normalizeFingerprint` 로 `SHA256:<43자>` 꼴로 맞춘다(앞 `SHA256:` 생략·끝 `=`·앞뒤 공백 허용, 그 밖은 BAD_INPUT — ssh 를 부르기 전에).
  - keyscan 결과 지문과 같으면 `hostKey` 에 바로 넣고 `pendingHost` 비우고 `HOST_UNCONFIRMED` 안내만 지운다(`confirmHost` 와 같은 정리) · 감사 `observe.host.confirm`(how: expected).
  - 다르면 아무것도 저장하지 않고 감사 `observe.host.mismatch` 뒤 `HOLD`("받은 지문 … 이 넣은 지문 … 과 달라 저장하지 않았다").
  - `expected` 가 없으면 지금 그대로 `pendingHost` 만.
- `src/web/api/observe.ts` scan-host 라우트가 `c.body.expectedFingerprint` 를 넘긴다(다른 키는 거절).
- `src/cli/observe.ts` `scan-host <id> --expect <SHA256:…>` 선택 플래그.
- `ui/src/pages/observe.tsx` AddSource
  - 3단계(SSH)에 "알고 있는 서버 지문 (선택)" 칸 + 구하는 법 안내 한 줄.
  - 저장 → 비밀 저장 → `scan-host`(넣었으면 `expectedFingerprint`). 지문 단계 실패는 "원천은 만들었어요" 꼴 경고로 보여 주고(원천 카드에서 다시), 성공이면 창을 닫는다.
- 패턴: 기존 "원천은 만들었어요. 인증 저장 실패" 흐름과 같다. 새 모듈·새 테이블 없음.

## 작업 항목
- 레인 1개(main) — 서버 함수·라우트·CLI·화면·시험·`web/` 다시 빌드.

## DoD
| id | 확인할 것 | 프로브 | 기대 | 사람 |
|---|---|---|---|---|
| D1 | 일치 → 바로 저장, 불일치 → HOLD·저장 없음·감사, 꼴 틀림 → BAD_INPUT(ssh 미호출), 비움 → pendingHost 만, 화면 칸·자동 받기 | `npx tsx --test --test-reporter=tap test/observe/host-fingerprint.test.ts` | `# fail 0`, 5건 이상 | 아니오 |
| D2 | 기존 관측 시험 그대로 | `npx tsx --test --test-reporter=tap test/observe/observe.test.ts test/observe/ui-structure.test.ts` | `# fail 0` | 아니오 |
| D3 | 위반 주입 — 비교를 끄면 D1 이 실패 | `fingerprint !== want)` 를 `false)` 로 바꾼 사본으로 D1 실행 | `INJECTION_FIRED` | 아니오 |
| D4 | 실제 SSH 서버에 아는 지문을 넣고 만들어 한 번에 "확인된 서버 지문" | — | — | 예 |

## 리스크
- 불일치 때 원천은 이미 만들어져 있다 — 지문은 저장하지 않으므로 읽기는 계속 막힌다(HOLD). 화면이 그 사실을 분명히 말한다.
- 사람이 넣은 값을 그대로 믿는 것이 아니라 **받은 값과 같을 때만** 저장하므로 첫 연결 위장 위험은 지금보다 줄어든다.
