// 창구 — 알림을 메신저(Telegram·Slack)·webhook 으로도 보낸다. 웹(이 화면)은 늘 켜져 있고, 여기 창구는 켜고 끄는 부품이다(기본 꺼짐).
// 메신저로는 알림과 "보류"만 — 승인·거절은 이 웹에서만. 비밀은 값이 아니라 환경변수 이름으로만 적고, 화면에는 있음·없음만 보인다.
// 창구는 이 PC 전체 설정이라 바꾸는 일은 전체 owner 만 한다(다른 사람은 보기만).
// 이 PC 밖 평문 http 주소는 '평문 http 허용'을 켠 창구만 보낸다 — 켜졌으면 경고, 꺼진 채 http 면 "막힘(보내지 않음)"을 늘 보인다.
import { useState } from "react";
import { BellRing, ChevronDown, ChevronRight, FlaskConical, Hash, KeyRound, LockOpen, Plus, Power, Send, Trash2, UserPlus, Webhook, X } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ActionButton, EmptyState, ErrorState, IdChip, Notice, PageHeader, PageSkeleton, Section, StateBadge, Tone, When } from "@/components/common";
import { SpecForm, type FieldSpec, type FormValues } from "@/components/spec-form";
import { useApi } from "@/hooks/use-api";
import { api, del, enc, post } from "@/lib/api";
import { SEVERITY, type StateMeta } from "@/lib/labels";
import { bumpChange, sessionStore, toast, useStore } from "@/lib/store";
import { firstWhy } from "@/lib/form-why";
import { channelNameTaken, deliveryDetail } from "@/lib/channel-text";
import type { Person } from "@/lib/types";

type Kind = "telegram" | "slack" | "webhook";
type AllowView = { telegramUserId: string; personId: string; personName: string | null };
type Today = { date: string; nonUrgentSent: number; urgentSent: number; cap: number; digestAt: string | null; queued: number };
type ChannelView = {
  id: string;
  kind: Kind;
  name: string;
  config: { url?: string; chatId?: string; apiBase?: string; dailyCap: number; allowPlainHttp?: boolean };
  secretEnv: string | null;
  secretPresent: boolean;
  /** 보내는 곳의 평문 http 상태(서버 판정) — allowed: 허용해서 암호화 없이 나감 · blocked: 허용 안 해 보내지 않음. */
  plainHttp: "https" | "loopback" | "allowed" | "blocked" | null;
  enabled: boolean;
  allowList: AllowView[];
  createdAt: string;
  polledAt: string | null;
  pollError: string | null;
  testAt: string | null;
  testStatus: string | null;
  testDetail: string | null;
  today: Today;
  last: { status: string; detail: string; at: string } | null;
};
type DeliveryRow = { notificationId: string; title: string; severity: string; kind: string; status: string; detail: string; at: string };
type QueuedRow = { notificationId: string; title: string; severity: string; queuedAt: string };
type SendResult = { status: string; detail: string };

/** 배송 결과 — 늘 기호 + 글자. 모름(ambiguous)은 다시 보내지 않는다. */
const DELIVERY: Record<string, StateMeta> = {
  sent: { sym: "✓", text: "보냄", tone: "ok" },
  ambiguous: { sym: "?", text: "모름 · 다시 안 보냄", tone: "warn" },
  refused: { sym: "⊘", text: "거부됨", tone: "bad" },
  failed: { sym: "✕", text: "실패", tone: "bad" },
  queued: { sym: "‖", text: "묶음 대기", tone: "muted" },
};

const KIND: Record<Kind, { label: string; hint: string; icon: typeof Send; grad: string }> = {
  telegram: { label: "Telegram", hint: "알림 + '보류' 버튼", icon: Send, grad: "from-[#4fa6f2] to-[#7c5cff]" },
  slack: { label: "Slack", hint: "알림만(답 받기 없음)", icon: Hash, grad: "from-[#ff9a6b] to-[#ff6fb5]" },
  webhook: { label: "Webhook", hint: "JSON 으로 POST · 서명 선택", icon: Webhook, grad: "from-[#2fbf92] to-[#4fa6f2]" },
};
const KINDS: Kind[] = ["telegram", "slack", "webhook"];
const TELEGRAM_API = "https://api.telegram.org";

const patch = <T,>(path: string, body: unknown) => api<T>("PATCH", path, body);

/** 평문 http 허용 칸 — 이 PC 밖 http 주소로 보내야 할 때만(폐쇄망 등). */
const PLAIN_FIELD: FieldSpec = {
  name: "allowPlainHttp",
  label: "평문 http 허용(꼭 필요할 때만)",
  type: "checkbox",
  hint: "켜면 이 PC 밖 http 주소로도 보내요 - 토큰·알림 내용이 암호화 없이 나가요. https 나 이 PC 안(127.0.0.1·localhost) 주소면 켜지 않아도 돼요.",
  warnWhenChecked: "⚠ 켰어요 - 이 PC 밖 http 주소면 토큰과 알림 내용이 암호화 없이 나가요.",
};

function fieldsFor(kind: Kind): FieldSpec[] {
  const name: FieldSpec = { name: "name", label: "이름", required: true, placeholder: kind === "telegram" ? "내 텔레그램" : kind === "slack" ? "팀 채널" : "사내 수신기" };
  const cap: FieldSpec = { name: "dailyCap", label: "하루 비긴급 상한", type: "number", value: "20", hint: "하루(UTC) 정보·주의 알림 상한이에요. 넘치면 하루 한 번 묶어 보내요. 긴급은 상한 밖." };
  if (kind === "webhook")
    return [
      name,
      { name: "url", label: "받을 주소", required: true, mono: true, placeholder: "https://example.com/orbit-hook", hint: "http(s) 주소만. 사용자·비밀번호는 넣지 마세요." },
      { name: "secretEnv", label: "서명 비밀이 든 환경변수 이름(선택)", mono: true, placeholder: "ORBIT_WEBHOOK_SECRET", hint: "있으면 X-Orbit-Signature: sha256=… 서명을 붙여요. 값은 적지 마세요." },
      cap,
      PLAIN_FIELD,
    ];
  if (kind === "slack")
    return [
      name,
      { name: "secretEnv", label: "webhook 주소가 든 환경변수 이름", required: true, mono: true, placeholder: "ORBIT_SLACK_WEBHOOK_URL", hint: "Slack incoming webhook 주소 자체가 비밀이라 이름만 적어요." },
      cap,
      PLAIN_FIELD,
    ];
  return [
    name,
    { name: "chatId", label: "대화방 id", required: true, mono: true, placeholder: "-1001234567890", hint: "숫자(그룹은 - 로 시작) 또는 @채널이름" },
    { name: "secretEnv", label: "봇 토큰이 든 환경변수 이름", required: true, mono: true, placeholder: "ORBIT_TELEGRAM_TOKEN", hint: "토큰 값은 적지 마세요 - 데몬을 띄운 셸 환경에서 읽어요." },
    { name: "apiBase", label: "API 기준 주소(선택)", mono: true, placeholder: "https://api.telegram.org", hint: "시험용 모의 서버를 쓸 때만 바꿔요." },
    cap,
    PLAIN_FIELD,
  ];
}

function AddChannel({ onDone }: { onDone: () => void }) {
  const [kind, setKind] = useState<Kind>("telegram");
  const submit = async (v: FormValues) => {
    const config: Record<string, unknown> = {};
    for (const k of ["url", "chatId", "apiBase", "dailyCap"] as const) if (v[k] !== undefined) config[k] = v[k];
    if (v.allowPlainHttp === true) config.allowPlainHttp = true;
    const ch = await post<ChannelView>("/api/channels", { kind, name: v.name, config, secretEnv: v.secretEnv });
    toast(`알림 채널을 만들었어요(꺼짐): ${ch.name}`, "ok");
    onDone();
  };
  return (
    <Section title="새 알림 채널" description="만들면 꺼진 채로 생겨요. 시험 발송으로 확인한 뒤 켜세요.">
      <div role="radiogroup" aria-label="알림 채널 종류" className="mb-4 grid gap-2 sm:grid-cols-3">
        {KINDS.map((k) => {
          const K = KIND[k];
          const I = K.icon;
          const on = k === kind;
          return (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => setKind(k)}
              className={cn(
                "flex min-w-0 items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left text-sm transition-colors",
                on ? "border-primary/60 bg-primary/5 ring-1 ring-primary/30" : "border-border hover:bg-muted/60",
              )}
            >
              <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-xl bg-linear-135 text-white", K.grad)}>
                <I className="size-4" aria-hidden="true" />
              </span>
              <span className="min-w-0">
                <span className="block font-semibold">{K.label}</span>
                <span className="block truncate text-xs text-muted-foreground" title={K.hint}>{K.hint}</span>
              </span>
            </button>
          );
        })}
      </div>
      <SpecForm key={kind} fields={fieldsFor(kind)} columns={2} submitLabel="만들기(꺼짐)" onSubmit={submit} fieldError={channelNameTaken} />
    </Section>
  );
}

function AllowList({ ch, owner, people, onChange }: { ch: ChannelView; owner: boolean; people: Person[]; onChange: () => void }) {
  const [uid, setUid] = useState("");
  const [pid, setPid] = useState("");
  const save = (list: { telegramUserId: string; personId: string }[]) => patch<ChannelView>(`/api/channels/${enc(ch.id)}`, { allowList: list });
  const plain = ch.allowList.map((e) => ({ telegramUserId: e.telegramUserId, personId: e.personId }));
  const target = pid || people[0]?.id || "";
  const addWhy = firstWhy([uid === "", "메신저 사용자 id 를 넣어 주세요"], [!/^\d{1,20}$/.test(uid), "사용자 id 는 숫자만이에요(최대 20자리) - 메신저의 숫자 id 를 넣어 주세요"], [target === "", "연결할 Orbit 사용자를 골라 주세요"]);
  return (
    <div className="space-y-2 rounded-2xl bg-muted/50 p-3">
      <div className="flex items-center gap-1.5 text-xs font-semibold">
        <UserPlus className="size-3.5" aria-hidden="true" /> 보류 버튼을 누를 수 있는 사람
      </div>
      {ch.allowList.length === 0 ? (
        <p className="text-xs text-muted-foreground">아무도 없어요 - 허용 목록이 비면 메신저 버튼은 모두 거절돼요.</p>
      ) : (
        <ul className="space-y-1">
          {ch.allowList.map((e) => (
            <li key={e.telegramUserId} className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
              <code className="rounded-md bg-background px-1.5 py-0.5 font-mono text-[12px]">{e.telegramUserId}</code>
              <span aria-hidden="true" className="text-muted-foreground">
                →
              </span>
              <span className="min-w-0 truncate font-medium" title={e.personName ?? "(없는 사람)"}>{e.personName ?? "(없는 사람)"}</span>
              {owner && (
                <ActionButton
                  size="icon-sm"
                  variant="ghost"
                  className="ml-auto rounded-full"
                  title="빼기"
                  onAct={() => save(plain.filter((x) => x.telegramUserId !== e.telegramUserId))}
                  ok="허용 목록에서 뺐어요"
                  after={onChange}
                >
                  <X />
                </ActionButton>
              )}
            </li>
          ))}
        </ul>
      )}
      {owner && (
        <div className="flex flex-wrap items-center gap-2">
          <Input value={uid} onChange={(e) => setUid(e.target.value.trim())} inputMode="numeric" placeholder="사용자 id(숫자)" aria-label="메신저 사용자 id(숫자)" className="h-8 w-44 font-mono text-[13px]" />
          <NativeSelect value={target} onChange={(e) => setPid(e.target.value)} aria-label="Orbit 사람" className="h-8 min-w-0">
            {people.map((p) => (
              <NativeSelectOption key={p.id} value={p.id}>
                {p.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <ActionButton
            size="sm"
            variant="secondary"
            className="rounded-full"
            disabled={addWhy !== null}
            disabledReason={addWhy}
            onAct={() => save([...plain.filter((x) => x.telegramUserId !== uid), { telegramUserId: uid, personId: target }])}
            ok="허용 목록에 추가했어요"
            after={() => {
              setUid("");
              onChange();
            }}
          >
            <Plus /> 추가
          </ActionButton>
        </div>
      )}
    </div>
  );
}

/** 시험 발송도 배송 기록에 '시험' 표지로 한 줄(ORB-269) — 서버는 마지막 시험 결과만 카드에 둔다(알림 배송 줄과는 따로). */
function DeliveryLog({ ch }: { ch: ChannelView }) {
  const q = useApi<{ deliveries: DeliveryRow[]; queued: QueuedRow[] }>(`/api/channels/${enc(ch.id)}/deliveries`);
  if (q.error) return <p className="text-xs text-bad">{q.error.message}</p>;
  if (!q.data) return <p className="text-xs text-muted-foreground">읽는 중…</p>;
  const { deliveries, queued } = q.data;
  const test = ch.testAt && ch.testStatus ? { at: ch.testAt, status: ch.testStatus, detail: ch.testDetail } : null;
  if (deliveries.length === 0 && queued.length === 0 && test === null) return <EmptyState compact title="아직 보낸 알림이 없어요" />;
  return (
    <ul className="divide-y divide-border/50 rounded-2xl bg-muted/40">
      {test && (
        <li className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 px-3 py-2 text-sm">
          <StateBadge k={test.status} table={DELIVERY} />
          <span className="flex min-w-0 items-center gap-1.5">
            <Tone tone="info">시험</Tone>
            <span className="truncate">시험 발송(마지막 한 번)</span>
          </span>
          <When iso={test.at} className="text-xs" />
          {test.status !== "sent" && test.detail && <span className="col-span-3 truncate text-xs text-muted-foreground" title={test.detail}>{deliveryDetail(test.status, test.detail)}</span>}
        </li>
      )}
      {queued.map((r) => (
        <li key={`q-${r.notificationId}`} className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2 text-sm">
          <StateBadge k="queued" table={DELIVERY} />
          <span className="min-w-0 flex-1 truncate" title={r.title}>{r.title}</span>
          <When iso={r.queuedAt} className="text-xs" />
        </li>
      ))}
      {deliveries.map((r) => (
        <li key={r.notificationId} className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 px-3 py-2 text-sm">
          <StateBadge k={r.status} table={DELIVERY} />
          <span className="min-w-0 truncate">
            <span className="mr-1 text-xs" aria-label={SEVERITY[r.severity]?.text ?? r.severity}>
              {SEVERITY[r.severity]?.sym ?? "●"}
            </span>
            {r.title}
          </span>
          <When iso={r.at} className="text-xs" />
          {r.detail && <span className="col-span-3 truncate text-xs text-muted-foreground" title={r.detail}>{deliveryDetail(r.status, r.detail)}</span>}
        </li>
      ))}
    </ul>
  );
}

function CapEditor({ ch, onChange }: { ch: ChannelView; onChange: () => void }) {
  const [cap, setCap] = useState(String(ch.config.dailyCap));
  const n = Number(cap);
  // 틀린 값이면 그 이유, 지금과 같아 꺼졌으면 그 이유 — 꺼진 단추마다 눈에 보이는 한 줄(ORB-294 S64, 툴팁만으로 두지 않는다)
  const badWhy = cap === "" || !Number.isInteger(n) || n < 0 || n > 1000 ? "0~1000 사이 정수를 넣어 주세요" : null;
  const capWhy = badWhy ?? (n === ch.config.dailyCap ? "지금 상한과 같아요 - 숫자를 바꾸면 저장할 수 있어요" : null);
  const ok = capWhy === null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <label htmlFor={`cap-${ch.id}`} className="text-xs text-muted-foreground">하루 비긴급 상한</label>
      <Input id={`cap-${ch.id}`} value={cap} onChange={(e) => setCap(e.target.value)} inputMode="numeric" className="h-7 w-16 text-center text-[13px] tnum" />
      <ActionButton size="xs" variant="ghost" className="rounded-full" disabled={!ok} disabledReason={capWhy} onAct={() => patch<ChannelView>(`/api/channels/${enc(ch.id)}`, { config: { dailyCap: n } })} ok="상한을 바꿨어요" after={onChange}>
        저장
      </ActionButton>
    </div>
  );
}

/** 평문 http 표시 + (owner) 켜고 끄기. https·이 PC 안 주소면 아무것도 그리지 않는다. */
function PlainHttpRow({ ch, owner, onChange }: { ch: ChannelView; owner: boolean; onChange: () => void }) {
  if (ch.plainHttp !== "allowed" && ch.plainHttp !== "blocked") return null;
  const on = ch.plainHttp === "allowed";
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Tone tone={on ? "warn" : "bad"} title={on ? "이 PC 밖 http 주소로 보내요 - 토큰·내용이 암호화 없이 나가요" : "이 PC 밖 http 주소라 보내지 않아요"}>
        <LockOpen className="size-3" aria-hidden="true" />
        {on ? "평문 http(허용됨 - 암호화 없이 나감)" : "평문 http 막힘(보내지 않음)"}
      </Tone>
      {owner &&
        (on ? (
          <ActionButton size="xs" variant="ghost" className="rounded-full" onAct={() => patch<ChannelView>(`/api/channels/${enc(ch.id)}`, { config: { allowPlainHttp: false } })} ok="평문 http 허용을 껐어요" after={onChange}>
            허용 끄기
          </ActionButton>
        ) : (
          <ActionButton
            size="xs"
            variant="ghost"
            className="rounded-full"
            onAct={() => patch<ChannelView>(`/api/channels/${enc(ch.id)}`, { config: { allowPlainHttp: true } })}
            confirmTitle="평문 http 를 허용할까요?"
            confirm={`허용하면 '${ch.name}' 의 알림 내용과 토큰이 암호화 없이 나가요. 폐쇄망처럼 https 를 쓸 수 없을 때만 켜세요. 켠 사실은 감사 기록에 남아요.`}
            confirmLabel="허용"
            danger
            ok="평문 http 를 허용했어요"
            after={onChange}
          >
            허용하기
          </ActionButton>
        ))}
    </div>
  );
}

function ChannelCard({ ch, owner, people, onChange }: { ch: ChannelView; owner: boolean; people: Person[]; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const K = KIND[ch.kind];
  const I = K.icon;
  const t = ch.today;
  const full = t.nonUrgentSent >= t.cap;
  return (
    <article className="surface flex min-w-0 flex-col gap-4 p-5">
      <div className="flex min-w-0 items-start gap-3">
        <span className={cn("flex size-11 shrink-0 items-center justify-center rounded-2xl bg-linear-135 text-white shadow-sm", K.grad)}>
          <I className="size-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-semibold" title={ch.name}>{ch.name}</h2>
          <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span>{K.label}</span>
            <IdChip id={ch.id} max="7rem" />
          </div>
        </div>
        <Tone tone={ch.enabled ? "ok" : "muted"}>
          <span aria-hidden="true">{ch.enabled ? "●" : "○"}</span>
          {ch.enabled ? "켜짐" : "꺼짐"}
        </Tone>
      </div>

      <div className="flex flex-wrap gap-1.5 text-xs">
        {ch.secretEnv === null ? (
          <Tone tone="muted">
            <KeyRound className="size-3" aria-hidden="true" /> 서명 없음
          </Tone>
        ) : (
          <Tone tone={ch.secretPresent ? "ok" : "bad"} title={ch.secretPresent ? "데몬 환경에 값이 있어요(값은 보이지 않아요)" : "데몬 환경에 이 이름의 값이 없어요 - 보내면 실패해요"}>
            <KeyRound className="size-3" aria-hidden="true" />
            <span className="max-w-[12rem] truncate font-mono" title={ch.secretEnv}>{ch.secretEnv}</span>
            {ch.secretPresent ? "있음" : "없음"}
          </Tone>
        )}
        {ch.secretEnv !== null && !ch.secretPresent && <span className="w-full text-xs text-bad">데몬 환경에 이 이름의 값이 없어요 - 지금 보내면 실패해요. 'orbit up' 을 띄운 셸에 값을 넣고 다시 띄워 주세요.</span>}
        <Tone tone={full ? "warn" : "info"} className="tnum" title="오늘(UTC) 보낸 비긴급 알림 / 상한">
          <BellRing className="size-3" aria-hidden="true" /> 오늘 {t.nonUrgentSent}/{t.cap}
        </Tone>
        {t.queued > 0 && <Tone tone="muted">묶음 대기 {t.queued}</Tone>}
        {t.urgentSent > 0 && <Tone tone="bad">긴급 {t.urgentSent}</Tone>}
      </div>

      {(ch.config.url || ch.config.chatId) && (
        <p className="min-w-0 truncate text-xs text-muted-foreground" title={ch.config.url ?? ch.config.chatId}>
          {ch.config.url ? <span className="font-mono">{ch.config.url}</span> : <>대화방 <span className="font-mono">{ch.config.chatId}</span></>}
        </p>
      )}
      {/* 봇 토큰이 가는 곳 — 기본(Telegram)이 아니면 보인다(전송 대상을 미리 보이기). */}
      {ch.kind === "telegram" && ch.config.apiBase && ch.config.apiBase !== TELEGRAM_API && (
        <p className="min-w-0 truncate text-xs text-warn" title={ch.config.apiBase}>
          보내는 곳(토큰 포함) <span className="font-mono">{ch.config.apiBase}</span>
        </p>
      )}

      <PlainHttpRow ch={ch} owner={owner} onChange={onChange} />

      <div className="space-y-1.5 text-sm">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">마지막 배송</span>
          {ch.last ? (
            <>
              <StateBadge k={ch.last.status} table={DELIVERY} />
              <When iso={ch.last.at} className="text-xs" />
            </>
          ) : (
            <span className="text-xs text-muted-foreground">아직 없어요{ch.testAt ? " (시험 발송은 아래 따로 · 배송 기록에 '시험'으로)" : ""}</span>
          )}
        </div>
        {ch.testAt && ch.testStatus && (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">시험 발송</span>
            <StateBadge k={ch.testStatus} table={DELIVERY} />
            <When iso={ch.testAt} className="text-xs" />
            {ch.testStatus !== "sent" && ch.testDetail && <span className="w-full truncate text-xs text-muted-foreground" title={ch.testDetail}>{deliveryDetail(ch.testStatus, ch.testDetail)}</span>}
          </div>
        )}
        {ch.kind === "telegram" && ch.enabled && (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">버튼 받기</span>
            {ch.pollError ? <Tone tone="bad">✕ {ch.pollError}</Tone> : ch.polledAt ? <When iso={ch.polledAt} prefix="확인 " className="text-xs" /> : <span className="text-xs text-muted-foreground">데몬이 곧 시작해요</span>}
          </div>
        )}
      </div>

      {ch.kind === "telegram" && <AllowList ch={ch} owner={owner} people={people} onChange={onChange} />}

      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
        {owner && (
          <>
            {ch.enabled ? (
              <ActionButton size="sm" variant="secondary" className="rounded-full" onAct={() => patch<ChannelView>(`/api/channels/${enc(ch.id)}`, { enabled: false })} ok="알림 채널을 껐어요" after={onChange}>
                <Power /> 끄기
              </ActionButton>
            ) : (
              <ActionButton
                size="sm"
                className="rounded-full"
                onAct={() => patch<ChannelView>(`/api/channels/${enc(ch.id)}`, { enabled: true })}
                confirmTitle="알림 채널을 켤까요?"
                confirm={`켜면 알림의 제목·본문이 ${K.label} 로 나가요(비밀 모양 값은 가려서). 메신저로는 알림과 '보류'만 - 승인·거절은 이 웹에서만 해요.`}
                confirmLabel="켜기"
                ok="알림 채널을 켰어요"
                after={onChange}
              >
                <Power /> 켜기
              </ActionButton>
            )}
            <ActionButton
              size="sm"
              variant="secondary"
              className="rounded-full"
              onAct={() => post<SendResult>(`/api/channels/${enc(ch.id)}/test`, {})}
              after={(r) => {
                const tone = DELIVERY[r.status]?.tone;
                toast(r.status === "sent" ? "시험 발송을 보냈어요" : `시험 발송: ${DELIVERY[r.status]?.text ?? r.status} - ${deliveryDetail(r.status, r.detail)}`, tone === "ok" || tone === "bad" ? tone : "warn");
                onChange();
              }}
            >
              <FlaskConical /> 시험 발송
            </ActionButton>
            <CapEditor key={ch.config.dailyCap} ch={ch} onChange={onChange} />
          </>
        )}
        <Button size="sm" variant="ghost" className="rounded-full" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? <ChevronDown /> : <ChevronRight />} 배송 기록
        </Button>
        {owner && (
          <ActionButton
            size="sm"
            variant="ghost"
            className="ml-auto rounded-full text-bad hover:text-bad"
            onAct={() => del(`/api/channels/${enc(ch.id)}`)}
            confirmTitle="알림 채널을 지울까요?"
            confirm={`알림 채널 '${ch.name}' 와 그 묶음 대기열·버튼 토큰을 지워요. 보낸 배송 기록은 알림에 남아요.`}
            confirmLabel="지우기"
            danger
            ok={`알림 채널을 지웠어요: ${ch.name}` /* 실행 장소·트래커와 같은 끝 알림(ORB-329 15) */}
            after={onChange}
          >
            <Trash2 /> 지우기
          </ActionButton>
        )}
      </div>
      {open && <DeliveryLog ch={ch} />}
    </article>
  );
}

export function ChannelsPage() {
  const session = useStore(sessionStore);
  const q = useApi<{ channels: ChannelView[] }>("/api/channels");
  const people = useApi<{ people: Person[] }>("/api/people");
  const [adding, setAdding] = useState(false);
  const err = q.error ?? people.error;
  if (err)
    return (
      <ErrorState
        error={err}
        onRetry={() => {
          q.reload();
          people.reload();
        }}
      />
    );
  if (!q.data || !people.data || !session) return <PageSkeleton />;
  const owner = session.person.role === "owner";
  const refresh = () => {
    q.reload();
    bumpChange();
  };
  const chans = q.data.channels;
  const ps = people.data.people;
  return (
    <div className="space-y-6">
      <PageHeader
        title="알림 채널"
        description="알림을 메신저·webhook 으로도 보내요. 이 웹은 늘 켜져 있고, 여기 알림 채널은 켜고 끄는 부품이에요(기본 꺼짐)."
        actions={
          owner ? (
            <Button className="rounded-full" variant={adding ? "secondary" : "default"} onClick={() => setAdding((v) => !v)}>
              {adding ? <X /> : <Plus />} {adding ? "닫기" : "알림 채널 추가"}
            </Button>
          ) : undefined
        }
      />
      <Notice tone="info" icon={<span aria-hidden="true">◇</span>}>
        메신저로는 <b>알림과 '보류'만</b> 해요 - 승인·거절은 본 화면이 있는 이 웹에서만. 비밀(토큰·주소)은 값이 아니라 <b>환경변수 이름</b>으로 적고, 데몬을 띄운 셸 환경에서 읽어요.
      </Notice>
      {!owner && (
        <Notice tone="muted" icon={<span aria-hidden="true">·</span>}>
          알림 채널은 이 PC 전체 설정이라 owner 만 바꿀 수 있어요. 여기서는 보기만 해요.
        </Notice>
      )}
      {owner && adding && (
        <AddChannel
          onDone={() => {
            setAdding(false);
            refresh();
          }}
        />
      )}
      {chans.length === 0 ? (
        <div className="surface">
          <EmptyState
            title="아직 알림 채널이 없어요 - 알림은 웹으로만 와요"
            hint={owner ? "Telegram·Slack·webhook 을 추가하면 휴대폰에서도 알림을 받을 수 있어요." : "Telegram·Slack·webhook 알림 채널은 이 PC 의 전체 owner 가 추가해요."}
            action={owner && !adding ? <Button className="rounded-full" onClick={() => setAdding(true)}><Plus /> 알림 채널 추가</Button> : undefined}
          />
        </div>
      ) : (
        <div className="stagger grid gap-4 lg:grid-cols-2">
          {chans.map((ch) => (
            <ChannelCard key={ch.id} ch={ch} owner={owner} people={ps} onChange={refresh} />
          ))}
        </div>
      )}
    </div>
  );
}
