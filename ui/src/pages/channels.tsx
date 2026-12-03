// 창구 - 알림을 메신저(Telegram·Slack)·webhook 으로도 보낸다. 웹(이 화면)은 늘 켜져 있고, 여기 창구는 켜고 끄는 부품이다(기본 꺼짐).
// 메신저로는 알림과 "보류"만 - 승인·거절은 이 웹에서만. 비밀은 값이 아니라 환경변수 이름으로만 적고, 화면에는 있음·없음만 보인다.
// 창구는 이 PC 전체 설정이라 바꾸는 일은 전체 owner 만 한다(다른 사람은 보기만).
// 이 PC 밖 평문 http 주소는 '평문 http 허용'을 켠 창구만 보낸다 - 켜졌으면 경고, 꺼진 채 http 면 "막힘(보내지 않음)"을 늘 보인다.
import { useState } from "react";
import { ro } from "@/lib/plain";
import { BellRing, ChevronDown, ChevronRight, FlaskConical, Hash, KeyRound, LockOpen, Plus, Send, Trash2, UserPlus, Webhook, X } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ActionButton, EmptyState, ErrorState, IdChip, CodeHint, Notice, PageHeader, PageSkeleton, PowerActionButton, Section, ListGroup, ListRow, Field, fieldAria, StateBadge, Tone, When, jumpToForm } from "@/components/common";
import { SpecForm, type FieldSpec, type FormValues } from "@/components/spec-form";
import { StatusIcon } from "@/components/status-icon";
import { useApi } from "@/hooks/use-api";
import { api, del, enc, post } from "@/lib/api";
import { CHANNELS_EMPTY } from "@/lib/empty";
import { SEVERITY, SHARED_STATUS, enabledStatus, type StateMeta } from "@/lib/labels";
import { bumpChange, sessionStore, toast, useStore } from "@/lib/store";
import { firstWhy } from "@/lib/form-why";
import { channelNameTaken, deliveryDetail, deliveryTitle } from "@/lib/channel-text";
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
  /** 보내는 곳의 평문 http 상태(서버 판정) - allowed: 허용해서 암호화 없이 나감 · blocked: 허용 안 해 보내지 않음. */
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

/** 배송 결과 - 늘 기호 + 글자. 모름(ambiguous)은 다시 보내지 않는다. */
const DELIVERY: Record<string, StateMeta> = {
  sent: { sym: "✓", text: "보냄", tone: "ok" },
  ambiguous: { sym: "?", text: "모름 · 다시 안 보냄", tone: "warn" },
  refused: { sym: "⊘", text: "거부됨", tone: "bad" },
  failed: SHARED_STATUS.failed,
  queued: { sym: "⏳", text: "묶음 대기", tone: "muted" },
};

const KIND: Record<Kind, { label: string; hint: string; icon: typeof Send }> = {
  telegram: { label: "Telegram", hint: "알림 + '보류' 버튼", icon: Send },
  slack: { label: "Slack", hint: "알림만(답 받기 없음)", icon: Hash },
  webhook: { label: "Webhook", hint: "JSON 으로 POST · 서명 선택", icon: Webhook },
};
const KINDS: Kind[] = ["telegram", "slack", "webhook"];
const TELEGRAM_API = "https://api.telegram.org";

function channelHost(raw: string): string {
  try { return new URL(raw).host; } catch { return "확인 못 함"; }
}

/** 줄에 올릴 문제 표지 하나 - 펼치지 않아도 "보내면 실패하는" 채널을 알아보게. 비밀 없음 > 버튼 받기 오류 > 마지막 배송 > 시험 발송 순. */
function channelProblem(ch: ChannelView): { tone: "bad" | "warn"; sym: string; text: string; title?: string } | null {
  if (ch.secretEnv !== null && !ch.secretPresent) return { tone: "bad", sym: SHARED_STATUS.failed.sym, text: "비밀 값 없음", title: "데몬 환경에 이 이름의 값이 없어요 - 지금 보내면 실패해요" };
  if (ch.kind === "telegram" && ch.enabled && ch.pollError) return { tone: "bad", sym: SHARED_STATUS.failed.sym, text: "버튼 받기 오류", title: ch.pollError };
  const bad = (status: string | null | undefined, what: string) => {
    const m = status ? DELIVERY[status] : undefined;
    return m && (m.tone === "bad" || m.tone === "warn") ? { tone: m.tone, sym: m.sym, text: `${what} ${m.text}` } : null;
  };
  return bad(ch.last?.status, "마지막 배송") ?? (ch.testAt ? bad(ch.testStatus, "시험 발송") : null);
}

const patch = <T,>(path: string, body: unknown) => api<T>("PATCH", path, body);

/** 평문 http 허용 칸 - 이 PC 밖 http 주소로 보내야 할 때만(폐쇄망 등). */
const PLAIN_FIELD: FieldSpec = {
  name: "allowPlainHttp",
  label: "평문 http 허용(꼭 필요할 때만)",
  type: "checkbox",
  hint: "켜면 이 PC 밖 http 주소로도 보내요 - 토큰·알림 내용이 암호화 없이 나가요. https 나 이 PC 안(127.0.0.1·localhost) 주소면 켜지 않아도 돼요.",
  warnWhenChecked: "⚠ 켰어요 - 이 PC 밖 http 주소면 토큰과 알림 내용이 암호화 없이 나가요.",
};

function fieldsFor(kind: Kind): FieldSpec[] {
  const name: FieldSpec = { name: "name", label: "이름", required: true, hint: "꺼진 채로 만들어요. 시험 발송으로 확인한 뒤 켜세요.", placeholder: kind === "telegram" ? "내 텔레그램" : kind === "slack" ? "팀 채널" : "사내 수신기" };
  const cap: FieldSpec = { name: "dailyCap", label: "하루 알림 상한(긴급 제외)", type: "number", value: "20", hint: "하루(UTC) 정보·주의 알림 상한이에요. 넘치면 하루 한 번 묶어 보내요. 긴급 알림은 상한과 상관없이 보내요." };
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
    <Section variant="boxed" title="새 알림 채널" id="add-channel">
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
                "flex min-w-0 items-center gap-2.5 rounded-lg border px-3 py-2.5 text-left text-sm transition-colors",
                on ? "border-primary/60 bg-primary/5 ring-1 ring-primary/30" : "border-border hover:bg-muted/60",
              )}
            >
              <span className="flex size-8 shrink-0 items-center justify-center text-muted-foreground">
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
    <div className="space-y-2 rounded-lg bg-muted/50 p-3">
      <div className="flex items-center gap-1.5 text-xs font-semibold">
        <UserPlus className="size-3.5" aria-hidden="true" /> 보류 버튼을 누를 수 있는 사람
      </div>
      {ch.allowList.length === 0 ? (
        <p className="text-xs text-muted-foreground">아무도 없어요 - 허용 목록이 비면 메신저 버튼은 모두 거절돼요.</p>
      ) : (
        <ul className="space-y-1">
          {ch.allowList.map((e) => (
            <li key={e.telegramUserId} className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
              <code className="rounded-md bg-background px-1.5 py-0.5 font-mono text-xs">{e.telegramUserId}</code>
              <span aria-hidden="true" className="text-muted-foreground">
                →
              </span>
              <span className="min-w-0 truncate font-medium" title={e.personName ?? "(없는 사람)"}>{e.personName ?? "(없는 사람)"}</span>
              {owner && (
                <ActionButton
                  size="icon-sm"
                  variant="ghost"
                  className="ml-auto rounded-md"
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
          <Field label="메신저 사용자 번호" htmlFor={`allow-user-${ch.id}`}><Input {...fieldAria(`allow-user-${ch.id}`)} value={uid} onChange={(e) => setUid(e.target.value.trim())} inputMode="numeric" placeholder="사용자 id(숫자)" className="h-8 w-full max-w-44 font-mono text-[13px]" /></Field>
          <Field label="Orbit 사람" htmlFor={`allow-person-${ch.id}`}><NativeSelect {...fieldAria(`allow-person-${ch.id}`)} value={target} onChange={(e) => setPid(e.target.value)} aria-label="Orbit 사람" className="h-8 min-w-0">
            {people.map((p) => (
              <NativeSelectOption key={p.id} value={p.id}>
                {p.name}
              </NativeSelectOption>
            ))}
          </NativeSelect></Field>
          <ActionButton
            size="sm"
            variant="outline"
            className="rounded-md"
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

/** 시험 발송도 배송 기록에 '시험' 표지로 한 줄(ORB-269) - 서버는 마지막 시험 결과만 카드에 둔다(알림 배송 줄과는 따로). */
function DeliveryLog({ ch }: { ch: ChannelView }) {
  const q = useApi<{ deliveries: DeliveryRow[]; queued: QueuedRow[] }>(`/api/channels/${enc(ch.id)}/deliveries`);
  if (q.error) return <p className="text-xs text-bad">{q.error.message}</p>;
  if (!q.data) return <p className="text-xs text-muted-foreground">읽는 중…</p>;
  const { deliveries, queued } = q.data;
  const test = ch.testAt && ch.testStatus ? { at: ch.testAt, status: ch.testStatus, detail: ch.testDetail } : null;
  if (deliveries.length === 0 && queued.length === 0 && test === null) return <EmptyState compact title="아직 보낸 알림이 없어요" />;
  return (
    <ul className="divide-y divide-border/50 rounded-lg bg-muted/40">
      {test && (
        <li className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 px-3 py-2 text-sm">
          <StateBadge k={test.status} table={DELIVERY} />
          <span className="flex min-w-0 items-center gap-1.5">
            <Tone tone="info">시험</Tone>
            <span className="truncate">시험 발송(마지막 한 번)</span>
          </span>
          <When iso={test.at} className="text-xs" />
          {test.status !== "sent" && test.detail && <span className="col-span-3 truncate text-xs text-muted-foreground" title={deliveryTitle(test.detail)}>{deliveryDetail(test.status, test.detail)}</span>}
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
          {r.detail && <span className="col-span-3 truncate text-xs text-muted-foreground" title={deliveryTitle(r.detail)}>{deliveryDetail(r.status, r.detail)}</span>}
        </li>
      ))}
    </ul>
  );
}

function CapEditor({ ch, onChange }: { ch: ChannelView; onChange: () => void }) {
  const [cap, setCap] = useState(String(ch.config.dailyCap));
  const n = Number(cap);
  // 틀린 값이면 그 이유, 지금과 같아 꺼졌으면 그 이유 - 꺼진 버튼마다 눈에 보이는 한 줄(ORB-294 S64, 툴팁만으로 두지 않는다)
  const badWhy = cap === "" || !Number.isInteger(n) || n < 0 || n > 1000 ? "0~1000 사이 정수를 넣어 주세요" : null;
  const capWhy = badWhy ?? (n === ch.config.dailyCap ? "지금 상한과 같아요 - 숫자를 바꾸면 저장할 수 있어요" : null);
  const ok = capWhy === null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Field label="하루 알림 상한(긴급 제외)" htmlFor={`cap-${ch.id}`} error={badWhy}>
      <Input {...fieldAria(`cap-${ch.id}`, { error: badWhy })} value={cap} onChange={(e) => setCap(e.target.value)} inputMode="numeric" className="h-7 w-16 text-center text-[13px] tnum" />
      </Field>
      <ActionButton size="sm" variant="ghost" className="rounded-md" disabled={!ok} disabledReason={capWhy} onAct={() => patch<ChannelView>(`/api/channels/${enc(ch.id)}`, { config: { dailyCap: n } })} ok="상한을 바꿨어요" after={onChange}>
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
          <ActionButton size="sm" variant="ghost" className="rounded-md" onAct={() => patch<ChannelView>(`/api/channels/${enc(ch.id)}`, { config: { allowPlainHttp: false } })} ok="평문 http 허용을 껐어요" after={onChange}>
            허용 끄기
          </ActionButton>
        ) : (
          <ActionButton
            size="sm"
            variant="ghost"
            className="rounded-md"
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
  const [expanded, setExpanded] = useState(false);
  const K = KIND[ch.kind];
  const I = K.icon;
  const t = ch.today;
  const full = t.nonUrgentSent >= t.cap;
  const problem = channelProblem(ch);
  return (
    <div className="min-w-0">
      <ListRow className="flex-wrap sm:flex-nowrap [&>div:last-child]:min-w-0 [&>div:last-child]:max-w-full [&>div:last-child]:shrink [&>button>span:last-child]:flex-wrap [&>button>span:last-child]:max-w-full [&>button>span:last-child]:shrink" icon={<I className="size-4" />} title={<>{ch.name}<span className="sr-only">{expanded ? "상세 접기" : "상세 펼치기"}</span></>} titleText={ch.name} meta={`${K.label} · 오늘 ${t.nonUrgentSent}/${t.cap}`}
        onClick={() => setExpanded((v) => !v)}
        badges={<>{problem && <Tone tone={problem.tone} title={problem.title}><span aria-hidden="true">{problem.sym}</span> {problem.text}</Tone>}{ch.plainHttp === "blocked" && <Tone tone="bad"><StatusIcon status="blocked" /> 평문 전송 막힘</Tone>}{ch.plainHttp === "allowed" && <Tone tone="warn">▲ 평문 전송 허용</Tone>}<StateBadge k={enabledStatus(ch.enabled)} table={SHARED_STATUS} /></>}
        action={<PowerActionButton enabled={ch.enabled} labelPrefix={`${ch.name} 알림`} title={`${ch.name} 알림 ${ch.enabled ? "끄기" : "켜기"}`} disabled={!owner} disabledReason={owner ? null : "전체 owner 만 알림 채널을 바꿀 수 있어요"}
          onAct={() => patch<ChannelView>(`/api/channels/${enc(ch.id)}`, { enabled: !ch.enabled })}
          confirmTitle={ch.enabled ? undefined : "알림 채널을 켤까요?"}
          confirm={ch.enabled ? undefined : `알림의 제목·본문이 ${K.label}${ro(K.label)} 나가요(비밀 모양 값은 가려서). 승인·거절은 이 웹에서만 해요.`}
          confirmLabel="켜기" ok={ch.enabled ? "알림 채널을 껐어요" : "알림 채널을 켰어요"} after={onChange} />} />
      <div hidden={!expanded} className="space-y-3 border-t border-border p-3">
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
          <BellRing className="size-3" aria-hidden="true" /> 오늘 보낸 알림 {t.nonUrgentSent}/{t.cap}(긴급 제외)
        </Tone>
        {t.queued > 0 && <Tone tone="muted">묶음 대기 {t.queued}</Tone>}
        {t.urgentSent > 0 && <Tone tone="bad">긴급 {t.urgentSent}</Tone>}
      </div>

      {ch.config.url && <p className="text-xs text-muted-foreground">받을 서버 <CodeHint code={channelHost(ch.config.url)} /></p>}
      {ch.config.chatId && <p className="text-xs text-muted-foreground">대화방 <IdChip id={ch.config.chatId} /></p>}
      {ch.kind === "telegram" && ch.config.apiBase && ch.config.apiBase !== TELEGRAM_API && <p className="text-xs text-warn">기본 Telegram 서버 대신 별도 서버로 토큰을 보내요. <CodeHint code={channelHost(ch.config.apiBase)} /></p>}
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
            {ch.testStatus !== "sent" && ch.testDetail && <span className="w-full truncate text-xs text-muted-foreground" title={deliveryTitle(ch.testDetail)}>{deliveryDetail(ch.testStatus, ch.testDetail)}</span>}
          </div>
        )}
        {ch.kind === "telegram" && ch.enabled && (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">버튼 받기</span>
            {ch.pollError ? <Tone tone="bad"><StatusIcon status="failed" /> {ch.pollError}</Tone> : ch.polledAt ? <When iso={ch.polledAt} prefix="확인 " className="text-xs" /> : <span className="text-xs text-muted-foreground">데몬이 곧 시작해요</span>}
          </div>
        )}
      </div>

      {ch.kind === "telegram" && <AllowList ch={ch} owner={owner} people={people} onChange={onChange} />}

      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
        {owner && (
          <>
            <ActionButton
              size="sm"
              variant="outline"
              className="rounded-md"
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
        <Button size="sm" variant="ghost" className="rounded-md" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? <ChevronDown /> : <ChevronRight />} 배송 기록
        </Button>
        {owner && (
          <ActionButton
            size="sm"
            variant="ghost"
            className="ml-auto rounded-md text-bad hover:text-bad"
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
      </div>
    </div>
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
  const toggleAdd = () => {
    setAdding(!adding);
    if (!adding) requestAnimationFrame(() => jumpToForm("add-channel"));
  };
  return (
    <div className="space-y-7">
      <PageHeader
        title="알림 채널"
        description="알림을 메신저나 webhook 으로도 받아요."
        actions={
          owner && (adding || chans.length > 0) ? (
            <Button className="rounded-md" variant={adding ? "outline" : "default"} onClick={toggleAdd}>
              {adding ? <X /> : <Plus />} {adding ? "닫기" : "알림 채널 추가"}
            </Button>
          ) : undefined
        }
      />
      <details className="text-[13px] text-muted-foreground"><summary className="min-h-6 cursor-pointer">알림 채널 사용 안내</summary><p>메신저로는 알림과 보류만 해요. 승인·거절은 이 웹에서 해요. 비밀 값 대신 환경변수 이름만 적어요.</p></details>
      {!owner && (
        <Notice tone="muted" icon={<span aria-hidden="true">·</span>}>
          알림 채널은 이 PC 전체 설정이라 전체 owner 만 바꿀 수 있어요. 여기서는 보기만 해요.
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
        !(owner && adding) && <EmptyState
          title={CHANNELS_EMPTY.title}
          hint={owner ? CHANNELS_EMPTY.hint : undefined}
          action={owner && <Button size="sm" variant="outline" onClick={toggleAdd}><Plus /> 알림 채널 추가</Button>}
        />
      ) : (
        <ListGroup aria-label="알림 채널 목록">
          {chans.map((ch) => (
            <ChannelCard key={ch.id} ch={ch} owner={owner} people={ps} onChange={refresh} />
          ))}
        </ListGroup>
      )}
    </div>
  );
}
