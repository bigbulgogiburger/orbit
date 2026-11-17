// 알림 창구 API(ORB-32) — 창구 목록·만들기·고치기(켜기·허용 사용자 매핑 포함)·지우기·시험 발송·배송 기록.
// 창구는 이 PC 전체 설정이라 바꾸는 일은 전체 owner 만 한다(프로젝트 owner·approver 도 403). 읽기는 로그인한 사람.
// 비밀은 값이 아니라 환경변수 이름만 오가고, 화면에는 "있음·없음"만 보인다.
// 평문 http 허용(config.allowPlainHttp)도 창구 설정이라 전체 owner 만 켠다. 목록에는 plainHttp(allowed·blocked 등)로 경고·막힘이 보인다.
import type { App } from "../../core/app.ts";
import { OrbitError, idOf } from "../../core/errors.ts";
import { channelDeliveries, lastDelivery, testChannel } from "../../gateway/deliver.ts";
import { CHANNEL_KINDS, type Channel, DEFAULT_DAILY_CAP, attentionToday, channelPlainHttp, createChannel, deleteChannel, getChannel, listChannels, secretPresent, updateChannel } from "../../gateway/store.ts";
import { getPerson } from "../../org/projects.ts";
import { type Handler, route } from "../router.ts";

/** 이 PC 전체 설정 — 전체 owner 만. */
const ownerOnly = (h: Handler): Handler => (c) => {
  if (c.person.role !== "owner") throw new OrbitError("FORBIDDEN", `${c.person.name} 님은 알림 채널을 바꿀 수 없어요 - 알림 채널은 이 PC 전체 설정이라 전체 owner 만 바꿀 수 있어요`);
  return h(c);
};

function nameOf(app: App, personId: string): string | null {
  try {
    return getPerson(app, personId).name;
  } catch {
    return null;
  }
}

/** 주소의 경로·쿼리를 가린다(호스트만) — 경로에 자격 증명을 넣는 webhook 수신기가 많다. */
function hostOnly(url: unknown): unknown {
  if (typeof url !== "string") return url;
  try {
    return `${new URL(url).origin}/…(주소 전체는 전체 owner 만 봐요)`;
  } catch {
    return "(주소 전체는 전체 owner 만 봐요)";
  }
}

/** http(s) 주소로 읽히는 글인가 — 글자 모양이 아니라 URL 파서로 본다("https:/host"·"https:host" 도 주소다, 4단 리뷰 r2). */
const parsesAsHttp = (v: string): boolean => {
  try {
    const u = new URL(v.trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
};
/** 설정 칸이 주소인가 — url 칸이거나 http(s) 주소로 읽히는 글(telegram apiBase 등). 경로에 비밀을 넣는 프록시·수신기가 있다. */
const isAddress = (k: string, v: unknown): boolean => k === "url" || (typeof v === "string" && parsesAsHttp(v));

/** 화면에 내보내는 모양 — 비밀 값은 없고 있음·없음만. 전체 owner 가 아니면 설정의 주소 칸은 모두 호스트만(4단 리뷰 r1). */
function view(app: App, ch: Channel, viewer?: { role: string }) {
  const config =
    viewer === undefined || viewer.role === "owner" ? ch.config : Object.fromEntries(Object.entries(ch.config).map(([k, v]) => [k, isAddress(k, v) ? hostOnly(v) : v]));
  return {
    ...ch,
    config,
    secretPresent: secretPresent(app, ch),
    plainHttp: channelPlainHttp(app, ch),
    allowList: ch.allowList.map((e) => ({ ...e, personName: nameOf(app, e.personId) })),
    today: attentionToday(app, ch),
    last: lastDelivery(app, ch.id),
  };
}

const chId = (params: Record<string, string>): string => idOf(params.id, "알림 채널");

route("GET", "/api/channels", ({ app, person }) => ({ channels: listChannels(app).map((ch) => view(app, ch, person)), kinds: CHANNEL_KINDS, defaultCap: DEFAULT_DAILY_CAP }));
route("GET", "/api/channels/:id", ({ app, params, person }) => view(app, getChannel(app, chId(params)), person));
route("GET", "/api/channels/:id/deliveries", ({ app, params }) => channelDeliveries(app, chId(params)));
route(
  "POST",
  "/api/channels",
  ownerOnly(({ app, body, actor }) => view(app, createChannel(app, { kind: body.kind, name: body.name, config: body.config, secretEnv: body.secretEnv, allowList: body.allowList }, actor))),
);
route(
  "PATCH",
  "/api/channels/:id",
  ownerOnly(({ app, params, body, actor }) => view(app, updateChannel(app, chId(params), { name: body.name, config: body.config, secretEnv: body.secretEnv, enabled: body.enabled, allowList: body.allowList }, actor))),
);
route(
  "DELETE",
  "/api/channels/:id",
  ownerOnly(({ app, params, actor }) => {
    deleteChannel(app, chId(params), actor);
    return { ok: true };
  }),
);
route("POST", "/api/channels/:id/test", ownerOnly(async ({ app, params, actor }) => testChannel(app, chId(params), actor)));

