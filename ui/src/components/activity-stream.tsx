import { CircleAlert, FileText, LoaderCircle, MessageSquare, Pause, Pencil, SlidersHorizontal, Terminal } from "lucide-react";
import { useRef, useState } from "react";
import { useActivityClock } from "@/hooks/use-activity";
import { activityVisible, type ActivityEntry } from "@/lib/activity";
import { activityEntryView, activityView, activityViewKey, UNKNOWN_STAGE, type ActivityViewState } from "@/lib/activity-view";
import { runKindLabel, type DelegateResult } from "@/lib/run-text";
import type { LivePulseProps } from "./live-pulse";
import { When } from "./common";
import { runOrbitSteps } from "./run-line";
import { Button } from "./ui/button";
import "./issue-activity.css";

const MAX_ENTRIES = 50;
const RECENT_ROWS = 6;
const clock = new Intl.DateTimeFormat("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const icons = { read: FileText, write: Pencil, command: Terminal, tool: SlidersHorizontal, text: MessageSquare, error: CircleAlert };
type RowKind = keyof typeof icons;
/** 멈춘 동안은 단계와 검사 · 리뷰 결과(result)를 함께 멈춘 값으로 그려요(ORB-483) - 단계만 멈추고 표지는 최신이면 어긋나요. */
type Snapshot = Pick<LivePulseProps, "run" | "connected"> & { now: number; end: number; result: DelegateResult | undefined };

function showsRow(entry: ActivityEntry): entry is ActivityEntry & { kind: RowKind } {
  return Object.hasOwn(icons, entry.kind);
}

function newEntries(before: ActivityEntry[], after: ActivityEntry[]): ActivityEntry[] {
  // A1 returns a rolling window ordered from oldest to newest, with no per-entry ID.
  // Compare the old suffix with the new prefix, including duplicate entries within a millisecond.
  const retained = before.slice(-MAX_ENTRIES);
  const next = after.slice(-MAX_ENTRIES);
  for (let count = Math.min(retained.length, next.length); count > 0; count--) {
    const offset = retained.length - count;
    if (next.slice(0, count).every((entry, i) => {
      const prev = retained[offset + i]!;
      return prev.at === entry.at && prev.kind === entry.kind && prev.target === entry.target;
    })) return next.slice(count);
  }
  return next;
}

function Timestamp({ at }: { at: string | null }) {
  const ms = Date.parse(at ?? "");
  return Number.isFinite(ms) ? <time dateTime={new Date(ms).toISOString()}>{clock.format(ms)}</time> : null;
}

function StreamNow({ run, connected, heading }: Pick<Snapshot, "run" | "connected"> & { heading: string }) {
  const text = useActivityClock(time => activityView(run, time, { connected }).stream);
  if (text === heading) return null;
  return <li className="act-line is-now">
    <span className="al-time">지금</span><LoaderCircle className="al-icon" aria-hidden="true" />
    <span>{text}</span>
  </li>;
}

function StageElapsed({ run, connected, now, frozen }: Snapshot & { frozen: boolean }) {
  const text = useActivityClock(time => activityView(run, frozen ? now : time, { connected }).stageElapsed);
  return text && <span aria-hidden="true"> · {text.slice(text.lastIndexOf(" ") + 1)}</span>;
}

function ActivityRows({ rows, newest }: {
  rows: readonly { entry: ActivityEntry & { kind: RowKind }; id: number }[];
  newest: number | null;
}) {
  return rows.map(({ entry, id }) => {
    const line = activityEntryView(entry)!;
    const Icon = icons[entry.kind];
    return <li key={id} className={id === newest ? "act-line is-new" : "act-line"} data-k={entry.kind}>
      <span className="al-time"><Timestamp at={entry.at} /></span>
      <Icon className="al-icon" aria-hidden="true" />
      <span className="al-text"><span className="al-verb">{line.text}</span>{line.target &&
        <span className="al-target issue-activity-target" title={line.target}>{line.target}</span>}</span>
    </li>;
  });
}

/** result: 위임의 검사 · 리뷰 결과(ORB-483) - 없으면 지나간 검사 · 리뷰 단계를 확인 전 모양으로 그려요. */
type ActivityStreamProps = LivePulseProps & { result?: DelegateResult };

/** Retain the selected run after it leaves useActivity().runs so the finished summary remains visible. */
export function ActivityStream(props: ActivityStreamProps) {
  return <RunActivityStream key={props.run.id} {...props} />;
}

function RunActivityStream({ run, connected, outcome, result }: ActivityStreamProps) {
  const [saved, setSaved] = useState(() => ({
    entries: run.activities, end: run.activities.length, newest: null as number | null,
    paused: null as Snapshot | null, count: 0,
  }));
  const [earlier, setEarlier] = useState(false);
  const pauseButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useActivityClock(now => activityViewKey(run, now, connected));
  const now = Date.now();
  let feed = saved;
  if (saved.entries !== run.activities) {
    const added = newEntries(saved.entries, run.activities);
    const count = added.filter(showsRow).length;
    const latest = added.findLastIndex(showsRow);
    feed = {
      ...saved, entries: run.activities, end: saved.end + added.length,
      newest: latest < 0 ? saved.newest : saved.end + latest + 1,
      count: saved.paused ? saved.count + count : 0,
    };
    setSaved(feed);
  }

  const expired = run.status !== "running" && !activityVisible(run, now);
  const paused = expired ? null : feed.paused;
  const snapshot: Snapshot = paused ?? { run, connected, now, end: feed.end, result };
  const shown = snapshot.run;
  const running = shown.status === "running";
  const view = activityView(shown, snapshot.now, { connected: snapshot.connected, outcome });
  const steps = runOrbitSteps(shown.kind, shown.stage, view.state, snapshot.result);
  // 지금 단계가 없으면: 위임 시작 직후는 읽는 중, 단계가 없는 종류는 종류 이름(모름이 아니다), 그 밖만 '단계를 확인 못 했어요'(ORB-537-6)
  if (running && !steps.some(step => step.state === "now")) steps.push({ label: view.stage ?? runKindLabel(shown), state: "now" });
  if (!running && view.state === "ended" && shown.kind === "delegate") steps.pop();
  if (view.state === "failed" && !steps.some(step => step.state === "fail")) {
    steps.unshift({ label: outcome === "orphaned" ? "끊김" : view.main, state: "fail" });
  }

  const rows = expired ? [] : shown.activities.slice(-MAX_ENTRIES).flatMap((entry, index, window) =>
    showsRow(entry) ? [{ entry, id: snapshot.end - window.length + index + 1 }] : []);
  const stageStart = Date.parse(shown.stageStartedAt ?? (shown.stage === "brain" ? shown.startedAt ?? "" : ""));
  const showCurrentRows = shown.stage !== "check" && shown.stage !== "card";
  const recent = rows.filter(({ entry }) => showCurrentRows && Date.parse(entry.at) >= stageStart).slice(-RECENT_ROWS);
  const previousAndCurrent = showCurrentRows ? rows : rows.filter(({ entry }) => Date.parse(entry.at) < stageStart);
  const hiddenCount = previousAndCurrent.length - recent.length;
  const displayRows = earlier ? previousAndCurrent : recent;
  const toggle = () => {
    if (paused) (run.status === "running" ? pauseButton.current : heading.current)?.focus();
    setSaved({ ...feed, paused: paused ? null : snapshot, count: 0 });
  };
  const currentDot = (state: ActivityViewState) => state === "long-quiet" ? "warn-diamond" : state;

  return <section className="activity-stream">
    <div className="as-head">
      <h2 ref={heading} tabIndex={-1}>{running ? "지금 하는 일" : "한 일"}</h2>
      {(running || paused !== null) && <Button ref={pauseButton} type="button" size="sm" variant="ghost" aria-pressed={paused !== null} onClick={toggle}>
        <Pause aria-hidden="true" /> {paused ? "실시간 갱신 다시 켜기" : "실시간 갱신 멈추기"}
      </Button>}
    </div>
    {paused && <div className="act-paused">
      <Pause size={14} aria-hidden="true" /> <span>멈춘 사이 {feed.count}줄</span>
    </div>}
    <ol className="act-stream" data-live={view.state} data-paused={paused !== null || undefined}>
      {steps.map(step => {
        const current = step.state === "now" && running;
        const hasStageStart = current && Number.isFinite(stageStart) && stageStart <= snapshot.now;
        return <li key={step.label} className="act-group" data-s={step.state}>
          <span className="ag-node" data-dot={current ? (shown.stage === null && step.label === UNKNOWN_STAGE ? "unknown" : currentDot(view.state)) : step.state} aria-hidden="true" />
          <div className="ag-body">
            <div className="ag-head">
              <span className="ag-name">{step.state === "done" ? "✓ " : step.state === "fail" ? "✕ " : ""}{step.label}</span>
              {hasStageStart && <span className="ag-time"><Timestamp at={new Date(stageStart).toISOString()} /> 시작
                <StageElapsed {...snapshot} frozen={paused !== null} />
              </span>}
              {step.state === "wait" && Number.isFinite(Date.parse(shown.endedAt ?? "")) && <span className="ag-time">
                <When iso={shown.endedAt} suffix="부터" />
              </span>}
            </div>
            {current && <div className="ag-rows">
              {hiddenCount > 0 && <Button type="button" variant="link" size="sm" className="act-more" aria-expanded={earlier}
                onClick={() => setEarlier(value => !value)}>{earlier ? "앞의 줄 접기" : "앞의 " + hiddenCount + "줄 보기"}</Button>}
              <ol className="act-lines">
                <ActivityRows rows={displayRows} newest={paused ? null : feed.newest} />
                {!paused && <StreamNow run={shown} connected={snapshot.connected} heading={step.label} />}
              </ol>
            </div>}
          </div>
        </li>;
      })}
    </ol>
    {!running && (expired ? <p className="act-note">
      자세한 활동 줄은 끝나고 2분 동안만 보여요. 결과는 <a className="text-primary underline" href={"#/runs?run=" + encodeURIComponent(run.id)}>실행 기록</a>에 남아 있어요.
    </p> : rows.length > 0 && <details><summary className="act-history">
      활동 {rows.length}줄 보기 <span className="text-muted-foreground">· 끝나고 2분 동안만 보여요</span>
    </summary><ol className="act-lines"><ActivityRows rows={rows} newest={null} /></ol></details>)}
    <p className="act-note">명령 인자 · 파일 내용 · 모델 글은 보이지 않아요. 무엇을 했는지 종류와 파일 이름만 남겨요.</p>
  </section>;
}
