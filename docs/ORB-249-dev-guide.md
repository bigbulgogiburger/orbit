# ORB-249 — 맥 Docker Desktop: 검진이 '데몬 꺼짐'(영어 원문)만 보이고 이 PC 엔진 context 를 안내하지 않음

UAT43(맥, work 레인): 터미널 `docker` 는 되는데(context `desktop-linux`, `~/.docker/run/docker.sock`) Orbit docker 장소(context 비움)는 늘 `--context default` 로 불러 `/var/run/docker.sock` 이 없어 실패. 실패 글은 영어 원문이 200자에서 잘렸고, 다른 엔진 칸을 쓰라는 말이 없었다.

## 결정 (unattended — 이슈 본문 '수정 방향(권장안)' 그대로)

- context 를 비운 docker 장소의 **장소 검진**이 default 엔진에 못 닿으면 `docker context ls --format json` 을 읽어(엔진 메타데이터만 — 그 엔진에 접속하지 않음) **이 PC 엔진**(unix 소켓·이 PC 이름 있는 파이프, `localEngine`) context 를 제안한다 — 결과 `suggestContext`. default·원격(tcp·ssh·다른 PC 파이프)·이름 규칙에 안 맞는 것은 빼고, 지금 쓰는 것(Current)을 앞에. docker 판마다 한 줄 JSON(28.x)·배열(옛 판) 둘 다 읽는다(`src/exec/wrap.ts` `localContexts`).
- 「이 엔진으로 바꾸기」(전체 owner, `POST /api/exec-locations/:id/context`): 서버가 바꾸기 **직전에** `context inspect` 로 이 PC 엔진인지 다시 보고(`engineProblem`, 원격·없음이면 HOLD), 엔진(context)만 바꾼다(이미지·네트워크 그대로, 감사 `exec.context`). 화면은 바꾼 뒤 바로 다시 검진한다. 실행 때도 지금처럼 context 가 원격이면 HOLD.
- 보안 그대로: 데몬 환경의 DOCKER_HOST 는 여전히 넘기지 않는다 — 사람이 고른 context 이름만 쓴다.
- 검진 실패 요약은 해요체 한국어(`데몬 꺼짐 — 이 PC 의 기본 docker 엔진(context default)에 닿지 못했어요. …`), docker 원문은 `detail`(가린 뒤, 상한 2000자)로 화면의 접힌 '자세히'에 끝까지. 원문은 지금 검진 결과에만 싣고 도구 표(DB)에는 남기지 않는다.
- CLI `orbit exec doctor` 도 제안 줄·자세히 줄을 보인다(바꾸기는 웹 화면에서 — 이 PC 전체 설정이라 owner).

## 시험

- `test/exec/orb249-context.test.ts`(6건) — `localContexts`(한 줄·배열·원격 제외·Current 앞) · 가짜 docker(`defaultDown`: default 만 없음, `context ls` 흉내)로 제안 → 바꾸기 → 검진 통과, 영어 원문은 요약에 없고 detail 에 끝까지 · 원격 context 는 제안 없음·직접 보내도 HOLD(설정 그대로) · 고른 context 장소는 목록을 안 읽음 · API owner 만(approver·viewer 403, 원격 409) · 화면 소스.
- 시험 도우미 `test/exec/fake-exec.mjs`·`helpers.ts` 에 `defaultDown`·`context ls`·`contextListArray` 를 더했다(기존 동작 그대로).

## 실제 확인 (이 맥의 진짜 Docker Desktop 28.5.1, 임시 홈 · 헤드리스 Chrome)

- context 비운 장소 `box` 검진: ✕ 사용 불가 + 한국어 요약 + 자세히 원문(`failed to connect to the docker API at unix:///var/run/docker.sock; … no such file or directory`, 잘림 없음) + "이 PC 의 docker 는 desktop-linux 를 써요" + 「이 엔진으로 바꾸기」 → 확인창 → 바꾼 뒤 다시 검진 **✓ 사용 가능**, 목록 `context desktop-linux`. 360 어둡게도 넘침 0.
- 스크린샷: `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/781e098d-c558-4e82-873f-ccc0c8baa87e/scratchpad/ui249/shots/*.png`. 사용자 docker context(`desktop-linux`)는 건드리지 않았다(Orbit 장소 설정만).

## 넓힌 범위 — UAT43 감사 J-32(이슈 댓글, 같은 가지 두 번째 커밋)

- **ssh 장소 검진도 해요체 + 다음 길**: 원격에 닿지 못하면(종료 코드 255) `sshProblem`(`src/exec/doctor.ts`)이 ssh 원문을 보고 한 줄로 — 호스트 이름 못 찾음 → "호스트 이름(또는 ~/.ssh/config 별칭)이 맞는지", 지문 확인 실패 → "터미널에서 한 번 ssh 로 접속해 지문 등록", Permission denied → "ssh 키가 원격 계정에 등록돼 있는지", 거절·시간 초과·경로 없음 → "서버가 켜져 있는지, 포트·방화벽", 모름 → "'자세히'에서 ssh 가 남긴 말". 원격 저장소 없음·시간 초과도 해요체 + 할 일. **ssh 원문은 `detail`**(화면의 접힌 '자세히(도구가 낸 원문)', 가린 뒤)로만 간다. ssh 장소 경고 '…이 PC 에서 돈다'도 해요체.
- **표지 글 나누기**: 도구 검진 카드는 "ssh 프로그램 · ✓ 이 PC 에 있음"(프로그램이 있는지만), 장소 줄은 "✓ 원격 연결 됨 / ✕ 원격 검진 실패"(docker 는 "엔진 연결 됨 / 엔진 검진 실패" — 닿았는데 원격 저장소만 없을 때 '닿지 못함'이라 하지 않게, 이유는 아래 줄이 말한다, Codex r2 MINOR 확정·수정) — 같은 화면의 'ssh ✓ 사용 가능'과 원격 실패가 엇갈려 보이던 것.
- 실행 경로(run 중 ssh 실패, `src/exec/ssh.ts`)의 이유 글은 기록·판정에 쓰여 이번에 바꾸지 않았다.
- 시험 `test/exec/orb249-ssh-doctor.test.ts`(3건) — ssh 원문 8가지의 요약이 해요체·다음 길·영어 없음 · 가짜 ssh 로 닿지 못함/저장소 없음 → reason 한국어, 원문은 detail · 화면 표지 글. 기존 `docker.test.ts` 의 문구 단언 `/닿지 못했다/` → `/닿지 못했어요/`(같은 세기).
- 실제 화면(임시 홈, 진짜 ssh 로 `build.example.invalid` 검진, 1280/360 밝게·어둡게): "✕ 원격 검진 실패 · 원격 호스트 이름을 찾지 못했어요 — …확인해 주세요", 원문 'Could not resolve hostname…'은 '자세히' 안에만, 도구 표 "ssh 프로그램 ✓ 이 PC 에 있음", 넘침 0. 스크린샷 `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/781e098d-c558-4e82-873f-ccc0c8baa87e/scratchpad/ui249/shots-ssh/*.png`(8장).
