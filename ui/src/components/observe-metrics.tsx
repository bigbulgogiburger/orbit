import { ActionButton, Field, fieldAria } from "@/components/common";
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
              disabled={!value.enabled} value={value[key]}
              onChange={(e) => onChange({ ...value, [key]: Number(e.target.value) })} />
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
  const [value, setValue] = useState(config ?? defaultMetrics);
  return (
    <div className="grid min-w-0 gap-3 sm:col-span-2">
      <MetricFields value={value} onChange={setValue} />
      <div className="flex justify-end">
        <ActionButton variant="outline"
          onAct={() => api("PATCH", `/api/observe/sources/${enc(sourceId)}`, { metrics: value })}
          after={reload} ok="수치 감시 설정을 저장했어요 - 지속 시간을 새로 세어요">
          수치 감시 설정 저장
        </ActionButton>
      </div>
    </div>
  );
}
export function MetricSummary({ config }: { config?: MetricConfig }) {
  const c = config ?? defaultMetrics();
  return (
    <p className="text-xs text-muted-foreground">
      {c.enabled
        ? `수치 감시 켜짐 · CPU ${c.cpuPercent}% · 메모리 ${c.memoryPercent}% · 디스크 ${c.diskPercent}% 초과 ${c.durationMinutes}분`
        : "수치 감시 꺼짐"}
    </p>
  );
}
