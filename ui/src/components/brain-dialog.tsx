// 두뇌 만들기·고치기(ORB-195) - 칸 채우는 양식이 아니라 고르는 순서대로: 종류 → 로그인 방식 → 모델 → 이름·하는 일 → (API 직접이면) 형식·주소 → 고급.
// API 키 값은 keyDraft 에만 잠깐 있다. 보내기 직전에 지역 상수로 옮기고 바로 비우며, 알림·로그·다른 state·URL 로 보내지 않는다. 대화상자를 닫으면 이 컴포넌트째 사라진다.
import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Loader2, Trash2 } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ActionButton, Field, fieldAria, ErrorState, Shimmer, Tone } from "@/components/common";
import { useApi } from "@/hooks/use-api";
import { api, del, enc, post } from "@/lib/api";
import {
  MODEL_CUSTOM,
  OWNER_ONLY_REASON,
  PRICING_OPTIONS,
  PRICING_RATES_TEXT,
  apiFormatOf,
  authChoices,
  authModeOf,
  baseUrlOf,
  brainBody,
  brainDescription,
  brainErrorText,
  envRejectText,
  brainFormProblem,
  brainKeyState,
  envNameOf,
  initialAuthMode,
  isUnsupported,
  keyChip,
  keyEditText,
  keyEnvFor,
  keyRejectText,
  modelPickOf,
  pricingPickOf,
  pricingRates,
  readBrainKinds,
  readBrains,
  resolveModel,
  suggestBrainName,
  type AuthChoice,
  type BrainCatalog,
  type BrainKindOption,
  type PricingPick,
} from "@/lib/brains";
import { secretDeleteConfirm } from "@/lib/confirm";
import { bumpChange, closeCreate, sessionStore, toast, useStore } from "@/lib/store";
import type { Brain, BrainAuthMode } from "@/lib/types";

const LEGEND = "text-[13px] font-medium";
const HINT = "text-xs text-pretty text-muted-foreground";
const AUTH_TITLE: Record<BrainAuthMode, string> = {
  "cli-login": "이 PC 로그인 그대로 쓰기(구독)",
  "vault-key": "API 키 넣기",
  env: "환경변수로 넘기기",
};

function ChoiceCard({ name, value, checked, disabled, onSelect, title, description }: { name: string; value: string; checked: boolean; disabled?: boolean; onSelect: () => void; title: string; description?: ReactNode }) {
  // 접근성 이름은 제목만, 설명은 따로(ORB-267) - 장식 기호(◉/○)·설명이 이름에 섞여 읽히지 않게
  const id = useId();
  return (
    <label
      className={cn(
        "relative flex min-w-0 flex-col gap-1 rounded-lg border p-3 transition-colors has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50",
        checked ? "border-primary bg-secondary/60" : "border-border hover:bg-muted/50",
        disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
      )}
    >
      <input type="radio" className="sr-only" name={name} value={value} checked={checked} disabled={disabled} onChange={onSelect} aria-labelledby={`${id}-t`} aria-describedby={description ? `${id}-d` : undefined} />
      <span className="flex min-w-0 items-center gap-2 text-sm font-semibold">
        <span aria-hidden="true">{checked ? "◉" : "○"}</span>
        <span id={`${id}-t`} className="min-w-0 break-words">{title}</span>
      </span>
      {description && <span id={`${id}-d`} className={HINT}>{description}</span>}
    </label>
  );
}

function BrainFormBody({ catalog, brains, stored, initialKind, owner, preferAuth }: { catalog: BrainCatalog; brains: Brain[]; stored: Brain | null; initialKind: BrainKindOption; owner: boolean; preferAuth?: "api-key" }) {
  const uid = useId();
  const isEdit = stored !== null;
  const storedMode = stored ? authModeOf(stored) : null;
  const vault = catalog.vault;
  const [kindName, setKindName] = useState(initialKind.kind);
  const [mode, setMode] = useState<BrainAuthMode | null>(() => initialAuthMode(storedMode, initialKind, vault, preferAuth));
  const [keyDraft, setKeyDraft] = useState("");
  // 두뇌는 저장했는데 키를 받지 않았으면 창을 닫지 않고 키 칸 아래에 이유(ORB-273) - 다시 누르면 키만 보낸다(같은 이름으로 또 만들지 않게).
  const [keyProblem, setKeyProblem] = useState<string | null>(null);
  const [brainSaved, setBrainSaved] = useState(false);
  // 저장한 이름은 고정한다 - 실패 뒤 목록이 다시 읽혀도 자동 이름이 바뀌거나 '이미 있는 이름' 에 걸리지 않게(Codex r1 MAJOR).
  const [savedName, setSavedName] = useState<string | null>(null);
  const [envName, setEnvName] = useState(() => (stored ? envNameOf(stored) : ""));
  // 변수 이름이 거절되면 그 칸 아래에(ORB-329 21) - 칸을 고치면 지운다
  const [envProblem, setEnvProblem] = useState<string | null>(null);
  const [modelPick, setModelPick] = useState(() => modelPickOf(stored?.model, initialKind.models));
  const [modelText, setModelText] = useState(() => (modelPickOf(stored?.model, initialKind.models) === MODEL_CUSTOM ? (stored?.model ?? "") : ""));
  const [nameDraft, setNameDraft] = useState<string | null>(stored?.name ?? null);
  const [permission, setPermission] = useState<"read-only" | "workspace-write">(stored?.permission ?? "read-only");
  // 값 매기는 방식(ORB-539) - 빈 글자는 기본(로그인 방식 따라). 저장된 단가 객체(API 직접)는 이 칸으로 바꾸지 않는다.
  const [pricing, setPricing] = useState<PricingPick>(() => pricingPickOf(stored));
  const rates = pricingRates(stored);
  const [apiFormat, setApiFormat] = useState(() => apiFormatOf(stored));
  const [baseUrl, setBaseUrl] = useState(() => baseUrlOf(stored));
  const [addressEdited, setAddressEdited] = useState(false);
  const addressHelp = stored?.baseUrlWarning === "query" ? "저장된 주소에 질의가 있어 가렸어요. 질의 없는 주소를 입력해 주세요"
    : stored?.baseUrlWarning === "hidden" ? "저장된 주소를 모두 보여 줄 수 없어요. 새 주소를 입력해 주세요" : undefined;
  const [label, setLabel] = useState(() => (stored ? brainDescription(stored) : ""));
  const [timeout, setTimeoutText] = useState(String(stored?.timeoutSec ?? ""));
  const [busy, setBusy] = useState(false);
  // 같은 순간 두 번 저장을 그 자리에서 막는다(ORB-261) - busy 는 다시 그린 뒤에야 버튼을 끈다.
  const pending = useRef(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [fieldProblem, setFieldProblem] = useState<{ field: string; text: string } | null>(null);
  // 「고급 설정」 접힘 - 그 안 칸(제한 시간)에 오류가 나면 연다(접힌 채면 오류도 초점도 보이지 않는다)
  const [advanced, setAdvanced] = useState(false);

  const kind = catalog.kinds.find((k) => k.kind === kindName);
  if (kind === undefined) return <p className="text-sm text-muted-foreground">이 종류는 지금 고를 수 없어요. 창을 닫고 다시 열어 주세요.</p>;

  const taken = brains.map((b) => b.name);
  const model = resolveModel(modelPick, modelText, kind.models);
  const name = savedName ?? nameDraft ?? suggestBrainName(kind.kind, model, taken);
  const keyEnv = keyEnvFor(kind, apiFormat);
  const choices = authChoices(kind, vault);
  const envChoice = choices.find((c) => c.mode === "env");
  const storedKey = stored && storedMode === "vault-key" ? brainKeyState(stored) : null;

  const pickKind = (k: BrainKindOption) => {
    setKindName(k.kind);
    setMode(initialAuthMode(null, k, vault, preferAuth)); // 「API 키로 연결」로 열었으면 종류를 바꿔도 키 방식(ORB-272)
    setKeyDraft("");
    setEnvName("");
    setModelPick("");
    setModelText("");
    setProblem(null);
  };
  const pickApi = (next: "anthropic" | "openai") => {
    // 그 형식의 기본 변수 이름이 칸에 그대로 있으면 새 형식의 기본으로 따라가게 비운다. 사람이 고쳐 적은 이름은 둔다.
    if (envName === keyEnv) setEnvName("");
    setApiFormat(next);
  };
  const pickMode = (m: BrainAuthMode) => {
    setMode(m);
    setKeyDraft("");
    setProblem(null);
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || pending.current || !owner) return;
    // 키만 남은 다시 시도에 빈 키면 보낼 것이 없다 - 성공으로 닫지 않고 키 칸에 다시 묻는다(Codex r2 MAJOR).
    if (brainSaved && mode === "vault-key" && keyDraft === "") {
      setKeyProblem("모델은 저장했어요. 키를 다시 넣어 주세요 - 키 없이 두려면 창을 닫으면 돼요.");
      return;
    }
    const found = brainFormProblem({ isEdit, name, taken: savedName === null ? taken : taken.filter((n) => n !== savedName), mode, storedMode, vaultOk: vault.ok, keyFilled: keyDraft !== "", env: envName, keyEnv, timeout, baseUrl });
    if (found !== null || mode === null) {
      const field = found?.includes("이름") && !found.includes("환경변수") ? "name" : found?.includes("API 키를") ? "key" : found?.includes("환경변수 이름") ? "env" : found?.startsWith("제한 시간") ? "timeout" : found?.startsWith("주소는") ? "base" : null;
      setProblem(field ? null : found);
      setFieldProblem(field && found ? { field, text: found } : null);
      if (field === "key") setKeyProblem(found);
      if (field === "env") setEnvProblem(found);
      if (field === "timeout") setAdvanced(true);
      if (field && typeof document !== "undefined") {
        const el = document.getElementById(`${uid}-${field}`);
        const fold = el?.closest("details");
        if (fold) fold.open = true; // 다시 그리기 전에 열어야 지금 초점이 들어간다
        el?.focus();
      }
      return;
    }
    setFieldProblem(null);
    const secret = mode === "vault-key" ? keyDraft : "";
    setKeyDraft("");
    setProblem(null);
    setKeyProblem(null);
    setEnvProblem(null);
    pending.current = true;
    setBusy(true);
    try {
      if (!brainSaved) {
        try {
          await post("/api/brains", {
            ...brainBody(stored, { name, kind: kind.kind, label, model, permission, mode, env: envName, keyEnv, timeout, api: apiFormat, baseUrl, pricing }),
            ...(addressEdited && stored?.baseUrlWarning ? { replaceBaseUrl: true } : {}),
          });
        } catch (err) {
          const text = brainErrorText(err);
          const onEnv = mode === "env" ? envRejectText(text, envName, keyEnv) : null;
          if (onEnv !== null) setEnvProblem(onEnv);
          else setProblem(text);
          return;
        }
      }
      if (secret !== "") {
        try {
          await api("PUT", `/api/brains/${enc(name)}/key`, { value: secret });
        } catch (err) {
          setBrainSaved(true);
          setSavedName(name);
          setKeyProblem(keyRejectText(err, secret));
          bumpChange();
          return;
        }
      }
      toast(isEdit ? `고쳤어요: ${name}` : `만들었어요: ${name}`, "ok");
      bumpChange();
      closeCreate();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  const authCard = (c: AuthChoice) => (
    <ChoiceCard key={c.mode} name={`${uid}-auth`} value={c.mode} checked={mode === c.mode} disabled={c.disabled || brainSaved} onSelect={() => pickMode(c.mode)} title={AUTH_TITLE[c.mode]} description={c.reason ?? undefined} />
  );

  return (
    <form onSubmit={save} noValidate autoComplete="off" className="flex min-w-0 flex-col gap-5">
      <fieldset className="min-w-0 space-y-2">
        <legend className={LEGEND}>종류</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {catalog.kinds.map((k) => (
            <ChoiceCard key={k.kind} name={`${uid}-kind`} value={k.kind} checked={kind.kind === k.kind} disabled={isEdit || brainSaved} onSelect={() => pickKind(k)} title={k.label} description={k.blurb} />
          ))}
        </div>
        {isEdit && <p className={HINT}>종류는 바꿀 수 없어요 - 다른 종류는 새로 만들어 주세요.</p>}
      </fieldset>

      <fieldset className="min-w-0 space-y-2">
        <legend className={LEGEND}>로그인 방식</legend>
        <div className="grid gap-2 sm:grid-cols-2">{choices.filter((c) => c.mode !== "env").map(authCard)}</div>
        {mode === "cli-login" && <p className={HINT}>Orbit 은 로그인 화면을 만들지 않고 로그인 정보를 받지 않아요. 터미널에서 이미 로그인해 둔 것을 그대로 써요.</p>}
        {mode === "vault-key" && (
          <Field label="API 키" htmlFor={`${uid}-key`} help="키는 이 PC 의 시크릿 저장소에만 두고, 이 모델을 돌릴 때만 꺼내요. 저장한 뒤에는 다시 보여 주지 않아요." error={keyProblem}>
            <Input {...fieldAria(`${uid}-key`, { help: true, error: keyProblem })} type="password" autoComplete="off" value={keyDraft} disabled={!vault.ok} onChange={(e) => setKeyDraft(e.target.value)} />

            {stored && storedKey !== null && (
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Tone tone={keyChip(storedKey).tone}>
                  <span aria-hidden="true">{keyChip(storedKey).sym}</span> {keyChip(storedKey).text}
                </Tone>
                <span className={HINT}>{keyEditText(storedKey)}</span>
                {storedKey !== "absent" && (
                  <ActionButton
                    size="sm"
                    variant="ghost"
                    className="rounded-md text-bad hover:text-bad"
                    disabled={!owner}
                    disabledReason={OWNER_ONLY_REASON}
                    onAct={() => del(`/api/brains/${enc(stored.name)}/key`).catch((err: unknown) => { throw new Error(brainErrorText(err)); })}
                    confirmTitle={secretDeleteConfirm("이 모델의 API 키").title}
                    confirm={`${secretDeleteConfirm("이 모델의 API 키").body} 키를 다시 넣을 때까지 이 모델은 돌지 않아요.`}
                    confirmLabel="키 지우기"
                    danger
                    ok="키를 지웠어요"
                    after={() => bumpChange()}
                  >
                    <Trash2 /> 키 지우기
                  </ActionButton>
                )}
              </div>
            )}
          </Field>
        )}
        {envChoice && (
          <details className="rounded-lg bg-muted/50 px-3 py-2" open={mode === "env"}>
            <summary className="min-h-6 cursor-pointer text-[13px] font-medium">고급: 환경변수로 넘기기{mode === "env" ? " (골랐어요)" : ""}</summary>
            <div className="mt-2 min-w-0 space-y-2">
              {authCard(envChoice)}
              {mode === "env" && (
                <Field label="변수 이름" htmlFor={`${uid}-env`} help="Orbit 을 띄운 터미널의 이 변수를 이 모델에게만 넘겨요. 값은 저장하지 않아요." error={envProblem}>
                  <Input {...fieldAria(`${uid}-env`, { help: true, error: envProblem })} value={envName} disabled={brainSaved} placeholder={keyEnv ?? undefined} spellCheck={false} onChange={(e) => { setEnvName(e.target.value); setEnvProblem(null); }} className="font-mono text-[13px]" />

                </Field>
              )}
            </div>
          </details>
        )}
      </fieldset>

      {/* 두뇌를 저장한 뒤 키만 실패했으면 키 칸 말고는 잠근다 - 바꾼 설정을 보내지 않고 성공으로 닫는 일이 없게(Codex r1 MAJOR). */}
      {/* 키 칸의 빨간 글이 이미 '두뇌는 저장했어요'를 말하면 같은 말을 되풀이하지 않는다(ORB-320 5) */}
      {brainSaved && <p className={HINT}>{keyProblem === null ? "모델은 이미 저장했어요. 지금은 키만 다시 넣을 수 있어요 - " : ""}다른 설정은 창을 닫고 모델 「고치기」에서 바꿔 주세요.</p>}
      <fieldset disabled={brainSaved} className="flex min-w-0 flex-col gap-5">
      <Field label="모델" htmlFor={`${uid}-model`}>
        {kind.models.length > 0 ? (
          <NativeSelect {...fieldAria(`${uid}-model`)} value={modelPick} onChange={(e) => setModelPick(e.target.value)} className="w-full">
            <NativeSelectOption value="">그 도구의 기본 모델</NativeSelectOption>
            {kind.models.map((m) => (
              <NativeSelectOption key={m} value={m}>
                {m}
              </NativeSelectOption>
            ))}
            <NativeSelectOption value={MODEL_CUSTOM}>직접 입력</NativeSelectOption>
          </NativeSelect>
        ) : (
          <Input {...fieldAria(`${uid}-model`)} value={modelText} placeholder="비워 두면 그 도구의 기본 모델" spellCheck={false} onChange={(e) => setModelText(e.target.value)} className="font-mono text-[13px] placeholder:font-sans" />
        )}
        {kind.models.length > 0 && modelPick === MODEL_CUSTOM && <Field label="모델 이름 직접 입력" htmlFor={`${uid}-custom-model`}><Input {...fieldAria(`${uid}-custom-model`)} aria-label="모델 이름 직접 입력" value={modelText} spellCheck={false} onChange={(e) => setModelText(e.target.value)} className="font-mono text-[13px]" /></Field>}
        {kind.kind === "orbit" && <p className={HINT}>API 직접 연결은 모델 이름을 넣어야 돌아요.</p>}
      </Field>

      <Field label="이름" htmlFor={`${uid}-name`} required error={fieldProblem?.field === "name" ? fieldProblem.text : null}>
        <Input {...fieldAria(`${uid}-name`, { required: true, error: fieldProblem?.field === "name" })} value={name} required disabled={isEdit} maxLength={40} spellCheck={false} onChange={(e) => { setNameDraft(e.target.value); setFieldProblem(null); }} className="font-mono text-[13px]" />
        <p className={HINT}>{isEdit ? "이름은 바꿀 수 없어요." : "영어 소문자로 시작해요(소문자·숫자·-·_, 40자까지). 골라 둔 종류·모델로 미리 채웠어요."}</p>
      </Field>

      <fieldset className="min-w-0 space-y-2">
        <legend className={LEGEND}>하는 일</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          <ChoiceCard name={`${uid}-perm`} value="read-only" checked={permission === "read-only"} onSelect={() => setPermission("read-only")} title="읽기만(리뷰·요약)" />
          <ChoiceCard name={`${uid}-perm`} value="workspace-write" checked={permission === "workspace-write"} onSelect={() => setPermission("workspace-write")} title="고치기까지(작업공간 안)" />
        </div>
      </fieldset>

      <Field label="값 매기는 방식" htmlFor={`${uid}-pricing`} help={rates ? "API 직접 설정에 적어 둔 단가로 금액을 계산해요. 여기서는 바꾸지 않아요." : "구독으로 치면 금액 합계에 넣지 않고 따로 세요. 기본은 로그인 방식을 따라가요."}>
        {rates ? (
          <Input {...fieldAria(`${uid}-pricing`, { help: true })} value={PRICING_RATES_TEXT} readOnly disabled />
        ) : (
          <NativeSelect {...fieldAria(`${uid}-pricing`, { help: true })} value={pricing} onChange={(e) => setPricing(PRICING_OPTIONS.find(([v]) => v === e.target.value)?.[0] ?? "")} className="w-full">
            {PRICING_OPTIONS.map(([v, text]) => (
              <NativeSelectOption key={v || "default"} value={v}>
                {text}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
      </Field>

      {kind.kind === "orbit" && (
        <fieldset className="min-w-0 space-y-2">
          <legend className={LEGEND}>API 형식</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            <ChoiceCard name={`${uid}-api`} value="anthropic" checked={apiFormat === "anthropic"} onSelect={() => pickApi("anthropic")} title="Anthropic" />
            <ChoiceCard name={`${uid}-api`} value="openai" checked={apiFormat === "openai"} onSelect={() => pickApi("openai")} title="OpenAI 호환" />
          </div>
          <Field label="주소(선택)" htmlFor={`${uid}-base`} help={addressHelp} error={fieldProblem?.field === "base" ? fieldProblem.text : null}>
            <Input {...fieldAria(`${uid}-base`, { help: addressHelp, error: fieldProblem?.field === "base" })} value={baseUrl} placeholder="https://api.example.com" spellCheck={false} onChange={(e) => { setBaseUrl(e.target.value); setAddressEdited(true); setFieldProblem(null); }} className="font-mono text-[13px]" />
          </Field>
        </fieldset>
      )}

      <details className="rounded-lg bg-muted/50 px-3 py-2" open={advanced} onToggle={(e) => setAdvanced(e.currentTarget.open)}>
        <summary className="min-h-6 cursor-pointer text-[13px] font-medium">고급 설정</summary>
        <div className="mt-2 grid min-w-0 gap-3 sm:grid-cols-2">
          <Field label="설명(선택)" htmlFor={`${uid}-label`}>
            <Input {...fieldAria(`${uid}-label`)} value={label} onChange={(e) => setLabel(e.target.value)} />
          </Field>
          <Field label="제한 시간(초)" htmlFor={`${uid}-timeout`} error={fieldProblem?.field === "timeout" ? fieldProblem.text : null}>
            <Input {...fieldAria(`${uid}-timeout`, { error: fieldProblem?.field === "timeout" })} type="number" min={1} placeholder="비워 두면 기본값" value={timeout} onChange={(e) => { setTimeoutText(e.target.value); setFieldProblem(null); }} />
          </Field>
        </div>
      </details>
      </fieldset>

      {problem !== null && (
        <p role="alert" className="text-sm break-words text-bad">
          <span aria-hidden="true">✕</span> {problem}
        </p>
      )}
      {(busy || !owner) && <p className={HINT}>{busy ? "저장하는 중이에요 - 끝날 때까지 기다려 주세요" : OWNER_ONLY_REASON}</p>}
      <div className="flex justify-end">
        <Button type="submit" disabled={busy || !owner} title={owner ? undefined : OWNER_ONLY_REASON} className="rounded-md px-5">
          {busy && <Loader2 className="animate-spin" />}
          {brainSaved ? "키 저장" : isEdit ? "저장" : "만들기"}
        </Button>
      </div>
    </form>
  );
}

/** preferAuth: 「API 키로 연결」(첫 세팅)로 열면 "api-key" - 새로 만들 때만 키 방식이 골라진 채 연다(ORB-272). */
export function BrainForm({ editName, preferAuth }: { editName?: string; preferAuth?: "api-key" }) {
  const kinds = useApi<unknown>("/api/brains/kinds");
  const list = useApi<unknown>("/api/brains");
  const session = useStore(sessionStore);
  const owner = session?.person.role === "owner";
  // 다시 읽기가 잠깐 실패해도 쓰던 값을 날리지 않게, 데이터가 없을 때만 오류 화면으로 간다.
  const failure = (kinds.data === undefined ? kinds.error : null) ?? (list.data === undefined ? list.error : null);
  if (failure) return <ErrorState error={failure} onRetry={() => { kinds.reload(); list.reload(); }} />;
  if (kinds.data === undefined || list.data === undefined)
    return (
      <div className="space-y-3 py-2" aria-busy="true">
        <Shimmer className="h-20" />
        <Shimmer className="h-9" />
      </div>
    );
  const catalog = readBrainKinds(kinds.data);
  const brains = readBrains(list.data);
  if (brains === null) return <p className="text-sm text-muted-foreground">모델 목록을 읽지 못했어요. 창을 닫고 다시 열어 주세요.</p>;
  const stored = editName === undefined ? null : (brains.find((b) => b.name === editName) ?? null);
  if (editName !== undefined && (stored === null || isUnsupported(stored))) return <p className="text-sm text-muted-foreground">이 모델은 고칠 수 없어요 - 지워졌거나 더 지원하지 않는 종류예요.</p>;
  const initialKind = stored ? catalog.kinds.find((k) => k.kind === stored.kind) : catalog.kinds[0];
  if (initialKind === undefined) return <p className="text-sm text-muted-foreground">{stored ? "이 종류는 지금 고칠 수 없어요 - 서버가 고를 수 있는 종류로 알려 주지 않았어요." : "고를 수 있는 종류가 없어요 - 서버에서 종류 목록을 읽지 못했어요."}</p>;
  return <BrainFormBody key={editName ?? "new"} catalog={catalog} brains={brains} stored={stored} initialKind={initialKind} owner={owner} preferAuth={preferAuth} />;
}
