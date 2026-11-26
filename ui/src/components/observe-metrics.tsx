import { ActionButton, Field, When, fieldAria } from "@/components/common";
import { Input } from "@/components/ui/input";
import { api, enc } from "@/lib/api";
import { useId, useState } from "react";

export type MetricConfig = {
  enabled: boolean;
  cpuPercent: number;
  memoryPercent: number;
  diskPercent: number;
  durationMinutes: number;
};
const readings = [["cpu", "CPU"], ["memory", "메모리"], ["disk", "디스크"]] as const;
type Reading = typeof readings[number][0];
const limitKey = { cpu: "cpuPercent", memory: "memoryPercent", disk: "diskPercent" } as const satisfies Record<Reading, keyof MetricConfig>;
export type MetricState = {
  last: Record<Reading, number> & { at: string };
  aboveSince: Partial<Record<Reading, string>>;
};
export const UNSAVED_OBSERVE_CHANGES = "저장하지 않은 변경이 있어요";

/** 기준값은 목록 다시 읽기로만 바뀌고, 사람이 고친 칸만 그 위에 남는다(#446 · 리뷰 네 번).
 * - 고친 칸(touched)만 기억한다. 손대지 않은 칸은 늘 최신 서버 값을 따른다.
 * - 저장 성공 응답은 보내는 사이 목록이 바뀌지 않았을 때만 기준값이 된다(서버가 고쳐 쓴 값 반영 · 늦은 응답이 더 새 목록 값을 되돌리지 않게).
 *   바뀌었으면 그 목록을 그대로 두고, 저장 뒤 다시 읽은 목록(after={reload})이 내용이 다를 때 기준값이 된다.
 * - 저장 중이 아니면, 기준값과 같아진 칸은 고친 칸에서 뺀다(되돌린 값이 뒤의 서버 변경을 덮어쓰지 않게).
 * - 저장 중에는 고친 칸을 놓지 않는다(보내는 값과 다른 되돌림 · 실패에도 남게). 저장이 끝나면 보낸 값과 같은 칸만 놓는다. */
export function useObserveSettings<T extends object>(loaded: T, equal = (a: T, b: T) => JSON.stringify(a) === JSON.stringify(b)) {
  // sentFrom 은 저장을 보낼 때의 목록 - 응답이 올 때 지금 목록과 같아야 응답을 기준으로 쓴다.
  type State = { loaded: T; saved: T; draft: T; touched: string[]; sending: boolean; sentFrom: T | null };
  const [state, setState] = useState<State>({ loaded, saved: loaded, draft: loaded, touched: [], sending: false, sentFrom: null });
  const field = (o: T, key: string) => o[key as keyof T];
  const overlay = (base: T, draft: T, touched: string[]) =>
    touched.length ? { ...base, ...Object.fromEntries(touched.map(key => [key, field(draft, key)])) } as T : base;
  if (!equal(loaded, state.loaded)) {
    const touched = state.touched.filter(key => state.sending || !Object.is(field(state.draft, key), field(loaded, key)));
    setState({ ...state, loaded, saved: loaded, touched, draft: overlay(loaded, state.draft, touched) });
  }
  const value = overlay(state.saved, state.draft, state.touched);
  return {
    value,
    dirty: !equal(value, state.saved),
    setValue: (next: T) => setState(current => {
      const shown = overlay(current.saved, current.draft, current.touched);
      const changed = Object.keys(next).filter(key => !Object.is(field(next, key), field(shown, key)));
      const touched = [...new Set([...current.touched, ...changed])]
        .filter(key => current.sending || !Object.is(field(next, key), field(current.saved, key)));
      return { ...current, draft: next, touched };
    }),
    /** 저장 요청을 보내기 직전에 true, 실패하면 false. 성공은 commit 이 정리한다. */
    sending: (on: boolean) => setState(current => ({ ...current, sending: on, sentFrom: on ? current.loaded : null })),
    /** 저장 성공 - 보낸 값과 같은 칸만 고친 칸에서 놓는다. 보내는 사이 목록이 안 바뀌었으면 응답을 기준값으로, 바뀌었으면 지금 목록을 둔다. */
    commit: (sent: T, response: T) => setState(current => {
      const quiet = current.sentFrom !== null && equal(current.sentFrom, current.loaded);
      const saved = quiet ? response : current.saved;
      // 보낸 값이나 새 기준값과 같아진 칸은 더는 고친 칸이 아니다(리뷰 7차)
      const touched = current.touched.filter(key => !Object.is(field(current.draft, key), field(sent, key)) && !Object.is(field(current.draft, key), field(saved, key)));
      // 여러 탭이 같은 설정을 동시에 저장하는 경합은 화면만으로 가릴 수 없다 - 서버 버전 검사(409) 후속 이슈에서 다룬다(리뷰 7차)
      return { ...current, saved, sending: false, sentFrom: null, touched, draft: overlay(saved, current.draft, touched) };
    }),
  };
}

export const defaultMetrics = (): MetricConfig => ({
  enabled: true, cpuPercent: 90, memoryPercent: 90,
  diskPercent: 90, durationMinutes: 5,
});
const limits = [
  ["cpuPercent", "CPU %", "90", "CPU 사용률이 이 값을 넘으면 살펴봐요.", 100],
  ["memoryPercent", "메모리 %", "90", "메모리 사용률이 이 값을 넘으면 살펴봐요.", 100],
  ["diskPercent", "디스크 %", "90", "가장 많이 찬 파일 시스템을 기준으로 봐요.", 100],
  ["durationMinutes", "지속 분", "5", "이 시간만큼 이어지면 이슈를 만들어요.", 60],
] as const;
/** 설정 화면 저장 전 검사 - 서버와 같은 범위(지속 분 1~1440). 비운 칸(NaN)도 여기서 걸러 첫 문제 하나를 돌려준다. 꺼도 서버는 값을 검사하니 늘 본다(#484). */
export function metricSaveError(value: MetricConfig): string | null {
  for (const [key, label, , , max] of limits) {
    const top = key === "durationMinutes" ? 1440 : max;
    if (!Number.isInteger(value[key]) || value[key] < 1 || value[key] > top) return `${label}에 1~${top} 사이 숫자를 넣어 주세요.`;
  }
  return null;
}
export function metricWizardErrors(value: MetricConfig) {
  return Object.fromEntries(limits.flatMap(([key, , , , max]) =>
    Number.isInteger(value[key]) && value[key] >= 1 && value[key] <= max ? [] : [[key, `1~${max} 사이 숫자를 넣어 주세요.`]]));
}

export function MetricFields({ value, onChange, wizardIds }: {
  value: MetricConfig;
  onChange: (next: MetricConfig) => void;
  wizardIds?: (key: string) => string;
}) {
  const id = useId();
  const errors = wizardIds ? metricWizardErrors(value) : {};
  return (
    <fieldset className="grid min-w-0 gap-3 sm:col-span-2">
      <legend className="mb-2 text-[13px] font-medium">수치 감시 임계값</legend>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={value.enabled}
          onChange={(e) => onChange({ ...value, enabled: e.target.checked, ...(!e.target.checked && wizardIds
            ? Object.fromEntries(limits.filter(([key]) => errors[key]).map(([key]) => [key, defaultMetrics()[key]])) : {}) })} />
        SSH 수치 감시 켜기
      </label>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {limits.map(([key, label, example, help, max]) => {
          const htmlFor = wizardIds?.(key) ?? id + "-" + key;
          const hint = wizardIds ? help : undefined;
          return <Field key={key} label={label} htmlFor={htmlFor} help={hint} error={errors[key]}>
            <Input {...fieldAria(htmlFor, { help: hint, error: errors[key] })} type="number" min={1} step={1}
              placeholder={example} max={!wizardIds && key === "durationMinutes" ? 1440 : max}
              disabled={!value.enabled} value={Number.isNaN(value[key]) ? "" : value[key]}
              // 비운 칸은 0 이 아니라 빈 칸(NaN)으로 둔다 - 0 을 넣으면 이어 친 값이 '085' 가 된다. 검사는 저장 때(#484)
              onChange={(e) => onChange({ ...value, [key]: e.target.value === "" ? Number.NaN : Number(e.target.value) })} />
          </Field>;
        })}
      </div>
      <p className="text-xs text-muted-foreground">
        Linux 서버에서 고정 읽기 명령으로 확인해요. 임계값 초과가 이어지면
        이슈를 만들고, 반복하면 같은 이슈의 횟수를 올려요.
        디스크는 파일 시스템 중 가장 높은 사용률을 봐요.
      </p>
    </fieldset>
  );
}
export function MetricSettings({ sourceId, config, reload }: {
  sourceId: string;
  config?: MetricConfig;
  reload: () => void;
}) {
  const { value, setValue, dirty, commit, sending } = useObserveSettings(config ?? defaultMetrics());
  const hint = useId();
  return (
    <div className="grid min-w-0 gap-3 sm:col-span-2">
      <MetricFields value={value} onChange={setValue} />
      {/* 버튼은 칸 줄의 왼쪽 끝에 고정(연결 설정 저장과 같은 꼴) - 위 칸이 두 열을 차지하니 이 줄도 두 열을 다 쓴다(#484) */}
      <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
        <ActionButton variant={dirty ? "default" : "outline"} aria-describedby={dirty ? hint : undefined}
          onAct={async () => {
            const invalid = metricSaveError(value);
            if (invalid) throw new Error(invalid);
            sending(true);
            try {
              const saved = await api<{ metrics?: MetricConfig }>("PATCH", `/api/observe/sources/${enc(sourceId)}`, { metrics: value });
              if (saved.metrics) commit(value, saved.metrics); else sending(false);
            } catch (error) { sending(false); throw error; }
          }}
          after={reload} ok="수치 감시 설정을 저장했어요 - 지속 시간을 새로 세어요">
          수치 감시 설정 저장
        </ActionButton>
        {dirty && <p id={hint} role="status" className="text-xs text-muted-foreground">{UNSAVED_OBSERVE_CHANGES}</p>}
      </div>
    </div>
  );
}
export function MetricSummary({ config, state }: { config?: MetricConfig; state?: MetricState }) {
  const c = config ?? defaultMetrics();
  if (!c.enabled) return <p className="text-xs text-muted-foreground">수치 감시 꺼짐</p>;
  if (!state) return <p className="text-xs text-muted-foreground">아직 읽은 수치가 없어요</p>;
  const at = Date.parse(state.last.at);
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 text-xs">
      <p>최근 수치 <When iso={state.last.at} /></p>
      <ul className="flex min-w-0 flex-wrap gap-x-3 gap-y-1">
        {readings.map(([key, label]) => {
          const value = state.last[key], limit = c[limitKey[key]];
          const minutes = Math.floor((at - Date.parse(state.aboveSince[key] ?? "")) / 60_000);
          const threshold = value <= limit ? `${limit}% 이하` : minutes >= 0
            ? `${limit}% 초과 ${minutes ? `${minutes}분` : "1분 미만"} · 기준 ${c.durationMinutes}분`
            : `${limit}% 초과 · 지속 시간 확인 못 함`;
          return <li key={key}><span className="font-medium">{label} {value}%</span> <span className="text-muted-foreground">({threshold})</span></li>;
        })}
      </ul>
    </div>
  );
}
