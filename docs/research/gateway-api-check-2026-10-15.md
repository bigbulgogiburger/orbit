# 알림 창구·트래커 바깥 API 문서 직접 대조 (2026-10-15, #41)

알림 창구(Telegram·Slack)와 트래커(GitLab)가 바깥 서비스에 보내는 요청을 **공식 문서와 한 줄씩** 맞춰 봤다.
4단 조사 때는 문서를 중계 프록시를 거쳐 읽었는데, 이번에는 GitLab 은 공식 사이트를 직접, Telegram·Slack 은 (이 환경 네트워크가 막아서) 공식 페이지를 바꾸지 않고 보관한 원본 사본으로 읽었다.

## 어떻게 읽었나

| 문서 | 읽은 방법 |
|------|-----------|
| GitLab REST API — [이슈](https://docs.gitlab.com/api/issues/)·[페이지 넘김](https://docs.gitlab.com/api/rest/#pagination) | 공식 사이트를 직접 읽음 |
| Telegram [Bot API](https://core.telegram.org/bots/api)·[봇 FAQ](https://core.telegram.org/bots/faq#my-bot-is-hitting-limits-how-do-i-avoid-this) | 이 작업 환경의 네트워크에서는 공식 사이트에 직접 닿지 않았다. 그래서 공식 페이지를 web.archive.org 가 **바꾸지 않고 그대로** 보관한 원본(`id_` 모드)으로 읽었다 — Bot API 는 2026-10-12 사본(맨 위 변경 기록 "Bot API 10.3, August 24, 2026"), FAQ 는 2026-10-11 사본. 중계 프록시가 아니라 원본 HTML 이다 |
| Slack [incoming webhook](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/)·[rate limits](https://docs.slack.dev/apis/web-api/rate-limits/)·[글 서식](https://docs.slack.dev/messaging/formatting-message-text/)·[chat.postMessage](https://docs.slack.dev/reference/methods/chat.postMessage/) | 이 작업 환경의 네트워크에서 공식 사이트에 직접 닿지 않아 위와 같이 web.archive.org 원본 사본으로 읽었다 — 2026-10-10·10-12·09-23·09-30 사본 |

"일치"는 지금 코드가 문서대로라는 뜻, "고침"은 이번에 고쳤고 시험이 붙었다는 뜻이다.

## Telegram Bot API

| 항목 | 문서가 말하는 것(근거) | 우리 코드 | 결과 |
|------|------------------------|-----------|------|
| 요청·응답 모양 | 응답 JSON 은 늘 `ok`(참·거짓), 실패면 `description`·`error_code`(내용은 바뀔 수 있음)·선택 `parameters`(ResponseParameters) — Bot API "Making requests" | `src/gateway/telegram.ts` `okOf`·`describe` — `ok` 를 못 읽으면 "모름"(ambiguous), `ok:false` 면 실패 | 일치 |
| HTTPS | "All queries to the Telegram Bot API must be served over HTTPS" — 단, 직접 띄우는 Local Bot API Server 는 따로 둘 수 있다 | `src/core/url.ts` 규칙: https 기본, 이 PC 안 http 는 허용, 그 밖 http 는 창구 설정 `allowPlainHttp` 가 있어야 | 고침(평문 http 규칙) |
| `sendMessage` `text` | "1-4096 characters after entities parsing" — `parse_mode` 를 안 쓰면 글 그대로 | `sendTelegram`: UTF-16 4000 단위로 자름(어느 셈법이든 4096 안). 예전엔 `slice` 라 이모지 같은 대리 문자 쌍을 반쪽으로 끊을 수 있었다 → `clipUnits` 로 쌍을 지킴 | 고침 |
| `parse_mode` | 선택. 주면 서식 해석 | 보내지 않는다(알림 글은 자료라 서식으로 읽히지 않게) | 일치 |
| 링크 미리보기 끄기 | `sendMessage` 표에 `link_preview_options`(LinkPreviewOptions `is_disabled`)만 있다. 옛 `disable_web_page_preview` 는 문서에서 빠졌다 | `link_preview_options: { is_disabled: true }` 로 바꿈 | 고침 |
| `reply_markup` 인라인 버튼 | InlineKeyboardMarkup — `inline_keyboard` 는 버튼 줄의 배열 | `[[{ text: "보류", callback_data }]]` 한 줄 한 버튼 | 일치 |
| `callback_data` | "1-64 bytes" | `"h:"` + 16바이트 hex(32자) = 34바이트 | 일치 |
| `getUpdates` `offset` | "greater by one than the highest among the identifiers of previously received updates", "recalculate offset after each server response" | `pollTelegramOnce`: 업데이트마다 `update_id + 1` 을 처리 **전에** 저장, 봇이 바뀌면 0 부터 | 일치 |
| `getUpdates` `timeout` | 초 단위 long polling, 기본 0(짧은 폴링은 시험용) | `POLL_TIMEOUT_SEC = 25` | 일치 |
| `getUpdates` `allowed_updates` | 받을 종류 목록. 부르기 전에 생긴 업데이트에는 안 먹는다 | `["callback_query", "message"]` — 그 밖 종류가 와도 버튼만 처리하고 글은 명령으로 읽지 않는다 | 일치 |
| `answerCallbackQuery` | 버튼을 누르면 이걸 부를 때까지 진행 표시가 돈다 — "necessary to react by calling answerCallbackQuery". `text` 는 "0-200 characters" | 버튼마다 부름. `text` 를 190 단위 안에서 쌍을 지켜 자름 | 일치 · 고침(자르기) |
| `parameters.retry_after` | "In case of exceeding flood control, the number of seconds left to wait before the request can be repeated" | 예전엔 429 를 "거부"(4xx)로 적고 기다리지 않았다 → `sendTelegram`: 10초 이하면 그만큼 기다렸다 **한 번만** 다시(처리 안 된 요청이라 중복 아님), 길면 "N초 뒤" 이유와 함께 failed. 받기 고리는 retry_after 만큼 쉼 | 고침 |
| `parameters.migrate_to_chat_id` | 그룹이 supergroup 으로 옮겨져 새 id 를 알려 줌 | 실패 이유에 "대화방 id 를 N 으로 고치세요" — 설정은 자동으로 바꾸지 않는다(사람이 고침) | 고침 |
| 보내기 속도 | FAQ: 한 대화방에 초당 1통 넘으면 결국 429, 그룹은 분당 20통 | 비긴급은 하루 상한·묶음(주의력 예산), 429 는 위처럼 | 일치 |

## Slack incoming webhook

| 항목 | 문서가 말하는 것(근거) | 우리 코드 | 결과 |
|------|------------------------|-----------|------|
| 보내는 모양 | `POST` + `Content-type: application/json` + `{"text": "…"}` — incoming webhook 문서 | `src/gateway/slack.ts` `sendSlack` | 일치 |
| 주소는 비밀 | "Your webhook URL contains a secret" | 주소는 환경변수에서만 읽고 이름만 저장, 오류 글에 주소 없음 | 일치 |
| 성공·오류 | 성공은 200 + 글 `ok`. 오류는 400·403·404 등 HTTP 상태 + 오류 이름(`invalid_payload`·`channel_not_found`·`channel_is_archived`·`action_prohibited`·`no_service` …) | 상태 코드로 sent·refused·failed. 예전엔 오류 이름을 버렸다 → 짧은 오류 이름이면 이유에 붙임(주소는 안 붙임) | 고침 |
| 속도·429 | incoming webhook 은 "1 per second", 짧은 몰림 허용. 넘으면 "HTTP 429 Too Many Requests … Retry-After" 머리(초) | 10초 이하면 그만큼 기다렸다 한 번만 다시, 길면 "N초 뒤" 이유와 함께 failed(다시 안 보냄) | 고침 |
| 글 길이 | chat.postMessage: text 는 4,000자 이하 권장, 40,000자를 넘으면 Slack 이 자른다 | 예전엔 자르지 않았다 → `slackText`: `&`·`<`·`>` 를 바꾼 **뒤** 길이로 4,000 안에서 자름(바꾼 글·대리 문자 쌍을 쪼개지 않음) | 고침 |
| 특수 글자 | `&`·`<`·`>` 는 제어 글자라 `&amp;`·`&lt;`·`&gt;` 로 바꾸라 — 그 셋만 | `slackEscape` | 일치 |
| 자동 호출 | 맨 위 `text` 의 `@here` 같은 글은 `link_names=1` 을 줄 때만 호출로 바뀐다 | `link_names` 를 보내지 않는다 — 알림 글 속 `@here` 는 글자 | 일치 |

## GitLab REST API (이슈 가져오기)

| 항목 | 문서가 말하는 것(근거) | 우리 코드 | 결과 |
|------|------------------------|-----------|------|
| `updated_after`·`updated_before` | "Return issues updated on or after / on or before the given time" — 같은 시각 포함 | `src/tracker/gitlab.ts` `fetchIssues` 의 keyset 이 같은 시각 포함을 전제로 경계를 다시 읽고 iid 로 한 번만 쓴다 | 일치 |
| `order_by`·`sort` | `created_at`(기본)·`updated_at` 등, `sort` 기본 `desc` | 늘 명시(`updated_at` 또는 창 안에서 `created_at`, `asc`) | 일치 |
| 페이지 넘김 | 오프셋(`page`·`per_page` 최대 100)이 기본. 이슈 목록의 keyset(`pagination=keyset`)은 **GitLab 18.3 부터**. 10,000 건 넘으면 `x-total` 머리를 안 준다 | 옛 판에서도 되게 **우리가 updated_at 으로 keyset**: 다음 요청은 `page=1`·`updated_after=(묶음의 가장 늦은 시각−1ms)`. 한 순간에 100개 넘게 바뀌면 그 1~2ms 창만 `created_at` 으로 keyset(창 안에서 요청 상한에 닿으면 창 안 위치까지 cursor 에 적어 다음 번이 그 자리에서 잇는다 — 창을 처음부터 다시 읽다 영영 못 벗어나지 않게). 끝까지 읽은 다음 번은 cursor−5분부터(늦게 저장된 이슈). `x-total` 은 안 쓴다 | 고침 |
| `iid` | 이슈 하나·메모 API 의 `issue_iid` 는 "The internal ID of a project's issue" | 번호는 iid 만. 예전엔 iid 가 없으면 전역 `id` 로 대신해 그 숫자로 다른 이슈에 메모가 달릴 수 있었다 → 건너뜀(skipped) | 고침 |
| 평문 http | (문서 밖 — 우리 규칙) 토큰이 `PRIVATE-TOKEN` 머리로 나간다 | 이 PC 밖 http 기준 주소는 트래커 설정 `allowPlainHttp` 가 있어야 부름(폐쇄망 옛 GitLab 을 막아 버리지 않되 명시로만). 토큰이 걸린 트래커에서 켜는 것은 전체 owner 만 | 고침 |

## 남은 한계

- Telegram·Slack 문서는 공식 사이트에 직접 닿지 않아 보관 원본으로 읽었다. 보관 날짜(2026-09-23 ~ 10-12) 뒤에 바뀐 것은 반영되지 않았다.
- 429 뒤에는 한 번만 다시 보낸다. 오래 기다리라는 응답(10초 넘음)은 다시 보내지 않고 failed 로 남긴다 — 그 알림은 그 창구로는 다시 가지 않는다(웹에는 남는다).
- GitLab 에서 같은 밀리초에 바뀌고 같은 밀리초에 만들어진 이슈가 100개를 넘으면 그 작은 창 안에서만 오프셋으로 넘긴다. 그 사이 그중 하나가 또 바뀌면 하나를 놓칠 수 있다 — 그때는 결과 글에 그 사실을 적는다.
