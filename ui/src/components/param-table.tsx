import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { RESERVED_JENKINS_PARAMETERS, tableChoices } from "@/lib/deploy-wizard";
import type { JobParameter, ParameterRule } from "../../../src/deploy/types.ts";

type RuleDraft = { kind: "fixed" | "enum" | "string" | "integer"; value: string; min: string; max: string };
export type RuleDrafts = Record<string, RuleDraft>;

export function tableRules(definitions: readonly JobParameter[], drafts: RuleDrafts): string {
  return JSON.stringify(Object.fromEntries(definitions.flatMap(definition => {
    const draft = Object.hasOwn(drafts, definition.name) ? drafts[definition.name] : undefined;
    if (!draft || definition.type === "secret" || definition.name.startsWith("ORBIT_")) return [];
    const number = (value: string) => value.trim() === "" ? NaN : Number(value);
    const rules: Record<RuleDraft["kind"], ParameterRule> = {
      fixed: { kind: "fixed", value: draft.value }, enum: { kind: "enum", values: tableChoices(definition) },
      string: { kind: "string", max: number(draft.max) }, integer: { kind: "integer", min: number(draft.min), max: number(draft.max) },
    };
    return [[definition.name, rules[draft.kind]]];
  })), null, 2);
}

const columns = "grid min-w-0 gap-2 px-3 py-2.5 @[600px]:grid-cols-[minmax(0,4fr)_minmax(0,1.5fr)_minmax(0,4fr)]";
const types = { fixed: "참 또는 거짓", enum: "고르기", string: "글", integer: "수", secret: "비밀" };

export function ParamTable({ definitions, drafts, change, disabled }: {
  definitions: readonly JobParameter[];
  drafts: RuleDrafts;
  change: (next: RuleDrafts) => void;
  disabled: boolean;
}) {
  return (
    <div className="@container min-w-0">
      <div role="table" aria-label="Jenkins 매개변수" className="divide-y rounded-lg border bg-card text-sm">
        <div role="row" className={`${columns} text-xs text-muted-foreground sr-only @[600px]:not-sr-only`}>
          <span role="columnheader">매개변수</span><span role="columnheader">job 의 기본값</span><span role="columnheader">Orbit 이 보낼 값</span>
        </div>
        {definitions.filter(definition => !definition.name.startsWith("ORBIT_")).map(definition => {
          const { name, type } = definition;
          const choices = tableChoices(definition);
          const fixedChoice = type === "fixed" || type === "enum";
          const defaultHidden = type !== "secret" && definition.defaultHidden === true;
          const preferredChoice = type === "secret" || defaultHidden ? undefined : definition.default;
          const draft = Object.hasOwn(drafts, name) ? drafts[name] : undefined;
          const set = (patch: RuleDraft) => change({ ...drafts, [name]: patch });
          const choose = (kind: string) => {
            if (kind === "omit") {
              const next = { ...drafts };
              delete next[name];
              change(next);
            } else if (kind === "fixed" || kind === "enum" || kind === "string" || kind === "integer") {
              const value = preferredChoice !== undefined && choices.includes(preferredChoice) ? preferredChoice : choices[0] ?? "";
              set({ kind, value, min: "1", max: kind === "integer" ? "10" : "200" });
            }
          };
          return <div role="row" key={name} className={`${columns} [overflow-wrap:anywhere]`}>
            <div role="rowheader"><p className="font-mono text-xs">{name}</p><p className="mt-0.5 text-xs text-muted-foreground">{types[type]}</p></div>
            <div role="cell" className="text-xs">
              <span className="font-mono">{type === "secret" || defaultHidden ? "가렸어요" : definition.default || "없음"}</span>
              {defaultHidden && <p className="mt-0.5 text-muted-foreground">이름이 비밀처럼 보여 기본값을 가렸어요.</p>}
            </div>
            <div role="cell" className="min-w-0 space-y-2">
              {type === "secret" ? <p className="text-xs text-muted-foreground">비밀값은 Jenkins 에서 관리해요.</p> : <>
                <NativeSelect aria-label={`${name} 보낼 값`} className="w-full" value={draft?.kind ?? "omit"} disabled={disabled} onChange={e => choose(e.target.value)}>
                  <NativeSelectOption value="omit">보내지 않기</NativeSelectOption>
                  {(!fixedChoice || choices.length > 0) && <NativeSelectOption value="fixed">늘 이 값 보내기</NativeSelectOption>}
                  {type === "enum" && choices.length > 0 && choices.length <= 30 && <NativeSelectOption value="enum">카드 받을 때 고르기</NativeSelectOption>}
                  {type === "string" && <NativeSelectOption value="string">카드 받을 때 글 쓰기</NativeSelectOption>}
                  {type === "integer" && <NativeSelectOption value="integer">카드 받을 때 숫자 쓰기</NativeSelectOption>}
                </NativeSelect>
                {type === "enum" && choices.length === 0 && <p className="text-xs text-muted-foreground">job 에서 고를 값을 읽지 못했어요. Jenkins 설정에서 선택값을 확인해 주세요.</p>}
                {draft?.kind === "fixed" && (fixedChoice
                  ? <NativeSelect aria-label={`${name} 늘 보낼 값`} className="w-full" value={draft.value} disabled={disabled} onChange={e => set({ ...draft, value: e.target.value })}>
                    {choices.map(choice => <NativeSelectOption key={choice} value={choice}>{choice || "빈 값"}</NativeSelectOption>)}
                  </NativeSelect>
                  : <Input aria-label={`${name} 늘 보낼 값`} value={draft.value} maxLength={200} disabled={disabled} onChange={e => set({ ...draft, value: e.target.value })} />)}
                {draft?.kind === "enum" && <p className="text-xs text-muted-foreground">{choices.join(" · ")}</p>}
                {draft?.kind === "string" && <label className="block text-xs">최대 글자 수<Input type="number" min={1} max={500} value={draft.max} disabled={disabled} onChange={e => set({ ...draft, max: e.target.value })} /></label>}
                {draft?.kind === "integer" && <div className="grid grid-cols-2 gap-2 text-xs">
                  <label className="min-w-0">최솟값<Input type="number" value={draft.min} disabled={disabled} onChange={e => set({ ...draft, min: e.target.value })} /></label>
                  <label className="min-w-0">최댓값<Input type="number" value={draft.max} disabled={disabled} onChange={e => set({ ...draft, max: e.target.value })} /></label>
                </div>}
              </>}
            </div>
          </div>;
        })}
        <div role="row" className={`${columns} text-xs [overflow-wrap:anywhere]`}>
          <span role="rowheader" className="font-mono">{RESERVED_JENKINS_PARAMETERS.join(" · ")}</span>
          <span role="cell">-</span><span role="cell" className="text-muted-foreground">Orbit 이 카드의 커밋과 번호로 채워요.</span>
        </div>
      </div>
    </div>
  );
}
