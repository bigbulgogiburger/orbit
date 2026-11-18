import { ActionButton } from "@/components/common";
import { Input } from "@/components/ui/input";
import { api, enc } from "@/lib/api";
import { useState } from "react";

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
export function MetricFields({ value, onChange }: {
  value: MetricConfig;
  onChange: (next: MetricConfig) => void;
}) {
  return (
    <fieldset className="grid min-w-0 gap-3 sm:col-span-2">
      <legend className="mb-2 text-[13px] font-medium">수치 감시 임계값</legend>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={value.enabled}
          onChange={(e) => onChange({ ...value, enabled: e.target.checked })} />
        SSH 수치 감시 켜기
      </label>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {([
          ["cpuPercent", "CPU %"], ["memoryPercent", "메모리 %"],
          ["diskPercent", "디스크 %"], ["durationMinutes", "지속 분"],
        ] as const).map(([key, label]) => (
          <label key={key} className="grid min-w-0 gap-1.5 text-sm">
            <span className="text-[13px] font-medium">{label}</span>
            <Input type="number" min={1} step={1}
              max={key === "durationMinutes" ? 1440 : 100}
              disabled={!value.enabled} value={value[key]}
              onChange={(e) => onChange({ ...value, [key]: Number(e.target.value) })} />
          </label>
        ))}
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
