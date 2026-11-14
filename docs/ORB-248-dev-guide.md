# ORB-248 — 화면 배치: 긴 글 넘침 · 관측 제목 쪼개짐 · 360px 칩·탭

UAT43(맥, d84dbcb) 디자인·좁은 화면 레인에서 나온 배치 결함 묶음. 빈 상태(#247)·권한별 단추(#244)는 범위 밖.

## 결정 (unattended — 이슈 본문 '수정 방향(권장안)' 그대로)

- **긴 글 넘침**: 원인은 shadcn `Textarea` 의 `field-sizing-content` — textarea 는 body 의 `overflow-wrap:anywhere` 를 물려받지 않아 띄어쓰기 없는 낱말 길이만큼 최소 폭이 커지고, 격자 칸이 그만큼 늘어났다. `components/ui/textarea.tsx` 기본 클래스에 `min-w-0 [overflow-wrap:anywhere]`(모든 Textarea 에 적용).
- **관측 제목 쪼개짐**: `AddSource` 가 창 밖 경고(`Notice`)를 단추 옆에 그려서 `PageHeader actions`(줄지 않음) 안에 들어갔다. 경고는 `onNotice` 로 올려 `ObservePage` 가 머리 **아래**에 그린다. 머리 actions 에는 단추만.
- **탭 줄**: 탭 막대가 `group-data-horizontal/tabs:h-9` 로 높이가 고정돼 줄바꿈된 탭이 막대 밖으로 떨어졌다. 공용 `WRAP_TABS`(`components/common.tsx`)로 높이 고정을 풀고 막대 안에서 줄바꿈 — 홈·SI/SM·실행 장소. SI/SM 의 옛 '옆으로 밀기'(ORB-186)는 360px 에서 '보고서' 탭이 스크롤 표시 없이 잘려 같은 줄바꿈으로 바꿨다(ORB-186 시험은 새 방식의 같은 강도 단언으로 교체, 탭 글자 안 꺾임은 그대로).
- **커밋 칩**: 이름표와 값이 따로 줄바꿈되던 것을 `Labeled`(이름표+값 한 덩어리, `whitespace-nowrap`)로 — 변경 화면 결정 카드 머리(base·head·tree·정책), 머지 게이트(가지 끝·head·base·합친 tree).
- **배포 줄**: `break-all` 한 줄이라 'build' 가 글자 중간에서 끊겼다 → id(아무 데서나 끊김)·queue·build(덩어리마다 줄바꿈 금지)로 나눔.
- **폴더 찾기 경로**: 앞을 줄이고 끝(지금 폴더 이름)을 보인다 — `dir="rtl"` + `text-left` + `<bdi dir="ltr">`.
- **에이전트 만들기**: '대화할 두뇌' 칸을 반 칸 → 한 줄 전체(종류·로그인·모델 글이 안 잘림). 두뇌 있는 양식 아래의 '양식으로 직접' 글 단추는 창 위 탭과 겹쳐 뺐다(두뇌 없음 분기의 주 단추는 그대로 — ORB-218).
- **긴 AI 지적**: 서버가 카드(`src/runner/card.ts`)·게이트(`src/merge/gate.ts`)에서 지적 글을 240자로 잘라(말줄임 없이) 보냈다 → 저장된 원문 상한 `MAX_FINDING_TEXT`(4000)까지 보내고, 화면 `LongText` 가 세 줄 말줄임 + 「전체 보기」. 제어 문자 지우기는 그대로.
  - 영향: 카드 화면 해시(`viewHash`)는 화면 전체를 해시하므로, **240자를 넘는 지적이 있는 카드**는 올린 뒤 처음 한 번 해시가 바뀐다 → 그 전에 답한 카드는 적용 때 "화면이 바뀌었다"(fail-closed)로 다시 읽어야 한다. 게이트 판정 해시는 지적 글을 넣지 않아 그대로.

## 시험

- `test/web/orb248-layout.test.ts` (10건) — 소스 구조(textarea·관측 경고 자리·WRAP_TABS·Labeled·배포 줄·폴더 rtl·두뇌 칸·LongText) + 진짜 카드·게이트로 300자 넘는 지적이 끝까지 오는지.
- `test/web/orb183-186-187-ui.test.ts` ORB-186-layout 한 건 — SI/SM 탭 기대를 새 방식으로.

## 실제 화면 확인 (헤드리스 Chrome CDP, 임시 홈 · 360/1280 · 밝게/어둡게)

- 스크립트 scratchpad `ui248/check.mjs`·`seed.sh`(긴 AI 지적 가짜 리뷰·깊은 폴더·관측 금고 쓰기는 가짜 503). 결과: 홈·SI/SM·변경 카드·머지 게이트·배포 카드 받기(띄어쓰기 없는 308자)·관측 경고·폴더 찾기·에이전트 만들기 — 넘침 0, 탭 막대 밖 0, 칩 갈라짐 0, 폴더 끝 이름 보임, '양식으로 직접' 1개, 관측 경고는 header 밖·제목 한 줄.
- 회귀 확인: textarea 고침만 되돌리면 배포 이유 칸이 main 2811px(360)·2656px(1280)로 넘침 — UAT43 증상 재현, 고치면 0.
- 스크린샷: `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/781e098d-c558-4e82-873f-ccc0c8baa87e/scratchpad/ui248/after/*.png`(40장), 되돌린 비교 `…/ui248/before-textarea/deploy-reason-*.png`.

## 넓힌 범위 — UAT43 감사 S028·S123(이슈 댓글, 같은 가지 두 번째 커밋)

- **360px 일감 목록**: 출처 칩(줄지 않는 Tone, 최대 160px)이 제목을 「관…」 한 글자로 밀어 두 관측 일감을 구별할 수 없었다 → 좁은 폭(<640px)에서는 제목을 두 줄까지(`line-clamp-2`, 긴 호스트 이름은 아무 데서나 줄바꿈) 보이고 출처 칩은 숨긴다(넓은 폭에서는 그대로 한 줄 + 칩). 제목이 출처를 말하는 관측 일감은 칩 없이도 구별된다.
- **Telegram 허용 목록 자리글**: '메신저 사용자 id(숫자)'가 176px 칸에서 잘렸다 → 자리글 "사용자 id(숫자)", 뜻은 보조 이름 "메신저 사용자 id(숫자)"에 그대로.
- 시험 `orb248-layout` 에 1건 추가(모두 12건).
- 실제 화면(임시 홈에 관측 일감 2개·Telegram 창구 심음, 360 밝게·어둡게·1280): 360 에서 제목 두 줄 "관측 경보 — build-a.example.invalid…" / "…build-b.example.invalid 응…" 로 구별, 칩 없음, 1280 은 한 줄 + 칩 160px · 자리글 필요 폭 95px < 칸 126px, 넘침 0. 스크린샷 `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/781e098d-c558-4e82-873f-ccc0c8baa87e/scratchpad/ui248/shots-audit/*.png`(6장).
