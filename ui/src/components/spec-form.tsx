// 간단한 폼 — fields 표로 그리고, 보낼 값은 옛 화면과 같은 규칙으로 만든다:
// 글자는 앞뒤 공백을 지우고 비면 보내지 않는다 · 숫자 칸은 Number · 체크는 true/false.
import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { Field, fieldAria } from "@/components/common";
import { ConnectPasteInput } from "@/components/connect-paste";
import type { PasteParser } from "@/lib/connect-paste-fields";
import { failToast } from "@/lib/store";
import { josa } from "@/lib/plain";

export type FieldSpec = {
  name: string;
  label: string;
  type?: "text" | "number" | "select" | "textarea" | "checkbox";
  options?: [string, string][];
  required?: boolean;
  placeholder?: string;
  value?: string | boolean;
  hint?: string;
  /** 체크박스를 켜면 바로 보이는 경고(ORB-269 — 평문 http 처럼 켜는 순간 알아야 하는 것). */
  warnWhenChecked?: string;
  mono?: boolean;
  /** 두 칸 너비로 그린다(넓은 화면). */
  wide?: boolean;
  /** "고급 설정" 접힘 안에 그린다 — 값은 다른 칸과 똑같이 보낸다(ORB-197). */
  advanced?: boolean;
  /** 칸 아래에 붙는 고르기 도구(예: 폴더 찾기, ORB-217) — 고른 값은 칸에 그대로 넣는다. */
  pick?: (value: string, set: (v: string) => void) => ReactNode;
  paste?: PasteParser;
};

export type FormValues = Record<string, string | number | boolean | undefined>;

export function SpecForm({
  fields,
  submitLabel,
  onSubmit,
  footer,
  className,
  columns = 1,
  blockWhy,
  fieldError,
  whyShownAbove = null,
  whyBeforeSubmit = false,
  focusFirst = false,
}: {
  fields: FieldSpec[];
  submitLabel: string;
  onSubmit: (v: FormValues) => Promise<void>;
  footer?: ReactNode;
  className?: string;
  columns?: 1 | 2;
  /** 지금 값으로는 보낼 수 없는 이유(ORB-272) — 있으면 제출 버튼을 끄고 그 아래 이유 한 줄. */
  blockWhy?: (v: Readonly<Record<string, string | boolean>>) => string | null;
  /** 서버 거절이 한 칸의 문제면(같은 이름 등) 4초 알림 대신 그 칸 아래 빨간 한 줄로 — 그 칸을 고치면 지운다(ORB-329 16, #273). */
  fieldError?: (err: unknown) => { field: string; text: string } | null;
  /** 다른 안내가 이미 말한 이유 — blockWhy 가 이 글이면 버튼은 끄되 이유 줄을 또 쓰지 않는다(ORB-329 12). */
  whyShownAbove?: string | null;
  /** 에이전트 만들기 창에서는 이유를 제출 버튼 바로 위에 둔다. */
  whyBeforeSubmit?: boolean;
  /** 그려지자마자 첫 칸에 초점(만들기 창) - 자료를 읽은 뒤에 양식이 그려지면 창이 '닫기' 버튼에 준 초점이 그대로 남았다. */
  focusFirst?: boolean;
}) {
  const uid = useId();
  const firstField = focusFirst ? fields.find((f) => !f.advanced && f.type !== "checkbox")?.name : undefined;
  const init = () => Object.fromEntries(fields.map((f) => [f.name, f.value ?? (f.type === "checkbox" ? false : "")])) as Record<string, string | boolean>;
  const [vals, setVals] = useState<Record<string, string | boolean>>(init);
  const [busy, setBusy] = useState(false);
  // 같은 순간 두 번 제출(빠른 두 번 클릭·엔터+클릭)을 그 자리에서 막는다 — busy 는 다시 그린 뒤에야 버튼을 끈다(ORB-261).
  const pending = useRef(false);
  const pasteRevision = useRef(0);
  const [fieldErr, setFieldErr] = useState<{ field: string; text: string } | null>(null);
  const set = (k: string, v: string | boolean) => {
    setVals((s) => ({ ...s, [k]: v }));
    if (fieldErr?.field === k) setFieldErr(null);
  };
  const why = blockWhy?.(vals) ?? null;
  const whyLine = why !== null && why !== whyShownAbove ? why : null; // GUARD:orb329-why-once
  const reason = whyLine !== null && <p id={`${uid}-why`} className="basis-full text-right text-xs text-pretty text-muted-foreground">{whyLine}</p>;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending.current || why !== null) return;
    const out: FormValues = {};
    for (const f of fields) {
      let v = vals[f.name];
      // 고른 값이 목록에 없으면(목록이 나중에 채워짐) 화면에 보이는 첫 항목을 보낸다.
      if (f.type === "select" && !(f.options ?? []).some(([o]) => o === v)) v = f.options?.[0]?.[0] ?? "";
      if (f.type === "checkbox") out[f.name] = v === true;
      else if (f.type === "number") out[f.name] = v === "" || v === undefined ? undefined : Number(v);
      else {
        const t = String(v ?? "").trim();
        out[f.name] = t === "" ? undefined : t;
      }
    }
    pending.current = true;
    setBusy(true);
    try {
      await onSubmit(out);
      pasteRevision.current++;
      setVals(init());
    } catch (err) {
      const fe = fieldError?.(err) ?? null; // GUARD:orb329-field-error
      if (fe !== null) setFieldErr(fe);
      else failToast(err);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} autoComplete="off" className={cn("flex flex-col gap-4", className)}>
      {[fields.filter((f) => !f.advanced), fields.filter((f) => f.advanced)].map((group, gi) => {
        if (group.length === 0) return null;
        const grid = (
      <div className={cn("grid gap-4", columns === 2 && "sm:grid-cols-2")}>
        {group.map((f) => {
          const id = `${uid}-${f.name}`;
          if (f.type === "checkbox")
            return (
              <label key={f.name} htmlFor={id} className={cn("flex cursor-pointer items-start gap-2.5 rounded-lg bg-muted/50 px-3 py-2.5 text-sm", columns === 2 && "sm:col-span-2")}>
                <Checkbox id={id} checked={vals[f.name] === true} onCheckedChange={(c) => set(f.name, c === true)} className="mt-0.5" />
                <span className="min-w-0 space-y-1 text-pretty">
                  <span className="block">{f.label}</span>
                  {f.hint && <span className="block text-xs text-muted-foreground">{f.hint}</span>}
                  {f.warnWhenChecked && vals[f.name] === true && (
                    <span role="alert" className="block text-xs font-medium text-warn">
                      {f.warnWhenChecked}
                    </span>
                  )}
                </span>
              </label>
            );
          // 고정폭은 값(id·주소)에만 — 한국어 자리표시 글은 비례 글꼴(#316 규칙, ORB-325 8·9).
          const input = (
            <Input
              {...fieldAria(id, { help: f.hint, error: fieldErr?.field === f.name, required: f.required })}
              autoFocus={f.name === firstField}
              type={f.type === "number" ? "number" : "text"}
              placeholder={f.placeholder}
              required={f.required}
              value={String(vals[f.name] ?? "")}
              onChange={(e) => set(f.name, e.target.value)}
              className={cn(f.mono && "font-mono text-[13px] placeholder:font-sans")}
            />
          );
          return (
            <Field key={f.name} label={f.label} htmlFor={id} required={f.required} help={f.hint} error={fieldErr?.field === f.name ? fieldErr.text : undefined} className={cn((f.wide || f.type === "textarea") && columns === 2 && "sm:col-span-2")}>
              {f.type === "select" ? (
                <NativeSelect {...fieldAria(id, { help: f.hint, error: fieldErr?.field === f.name, required: f.required })} autoFocus={f.name === firstField} value={String(vals[f.name] ?? "")} onChange={(e) => set(f.name, e.target.value)} className="w-full">
                  {(f.options ?? []).map(([v, t]) => (
                    <NativeSelectOption key={v} value={v}>
                      {t}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              ) : f.type === "textarea" ? (
                <Textarea {...fieldAria(id, { help: f.hint, error: fieldErr?.field === f.name, required: f.required })} autoFocus={f.name === firstField} rows={3} placeholder={f.placeholder} required={f.required} value={String(vals[f.name] ?? "")} onChange={(e) => set(f.name, e.target.value)} />
              ) : f.paste ? (
                <ConnectPasteInput key={pasteRevision.current} input={input} field={f.name}
                  parse={f.paste} values={vals} labels={Object.fromEntries(fields.map(field => [field.name, field.label]))}
                  apply={patch => {
                    setVals(prev => ({ ...prev, ...patch }));
                    if (fieldErr && fieldErr.field in patch) setFieldErr(null);
                  }} />
              ) : input}
              {f.pick?.(String(vals[f.name] ?? ""), (v) => set(f.name, v))}
            </Field>
          );
        })}
      </div>
        );
        return gi === 0 ? (
          <div key="main">{grid}</div>
        ) : (
          <details key="advanced" className="rounded-lg bg-muted/30 px-3 py-2">
            <summary className="cursor-pointer text-sm font-medium">고급 설정</summary>
            <div className="mt-3">{grid}</div>
          </details>
        );
      })}
      {busy && <p role="status" className="text-xs text-muted-foreground">{submitLabel}{josa(submitLabel, "을", "를")} 진행하는 중이에요…</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {footer}
        {whyBeforeSubmit && reason}
        <Button type="submit" disabled={busy || why !== null} aria-describedby={whyLine !== null ? `${uid}-why` : undefined} className="rounded-md px-5">
          {busy && <Loader2 className="animate-spin" />}
          {submitLabel}
        </Button>
        {!whyBeforeSubmit && reason}
      </div>
    </form>
  );
}
