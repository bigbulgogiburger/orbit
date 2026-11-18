// 일감 초안 카드(ORB-198) — 서버 초안으로 칸을 채우고 사람이 고친다. [맡기기]를 누르기 전에는 아무 요청도 보내지 않는다.
// 보내는 값은 화면에 보이는(고친) 네 칸뿐(commitBody) — 담당은 대화의 에이전트로 서버가 정하고, 자동 시작·권한·두뇌 칸은 없다.
// 글은 입력 칸·Prose(글자 그대로)로만 그린다.
import { useState } from "react";
import { Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { Notice, Prose } from "@/components/common";
import { type ClarifyLine, type WorkCommitBody, type WorkDraftView, commitBody, draftNotesToShow } from "@/lib/clarify";
import { toast } from "@/lib/store";

const KINDS: [string, string][] = [["task", "작업"], ["change", "변경 요청"], ["incident", "장애"], ["inquiry", "문의"], ["routine", "정기 점검"], ["alert", "알림"]];
const PRIORITIES = ["P1", "P2", "P3", "P4"];

export function WorkDraftCard({ draft, chat, slotLabels, onCommit, refine = false }: { draft: WorkDraftView; chat: readonly ClarifyLine[]; slotLabels: Record<string, string>; onCommit: (body: WorkCommitBody) => Promise<void>; refine?: boolean }) {
  const notes = draftNotesToShow(draft.notes, chat);
  const [form, setForm] = useState<WorkCommitBody>({ title: draft.title, body: draft.body, kind: draft.kind, priority: draft.priority });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof WorkCommitBody) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const commit = async () => {
    setBusy(true);
    try {
      await onCommit(commitBody(form));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "bad");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3 rounded-2xl border p-3" data-testid="work-draft">
      <p className="text-sm font-medium">{refine ? "정리 결과를 확인하고 같은 이슈에 저장해 주세요. 저장한 뒤 위임할 에이전트를 고를 수 있어요." : "이슈 초안 - 확인하고 고친 뒤 [위임]를 눌러 주세요. 담당은 이 에이전트예요."}</p>
      {notes && <Prose text={notes} className="text-xs text-muted-foreground" />}
      {draft.missing.length > 0 && <Notice tone="warn">확인 필요: {draft.missing.map((k) => slotLabels[k] ?? k).join(", ")}</Notice>}
      <label className="block space-y-1 text-xs font-medium">
        제목
        <Input value={form.title} onChange={set("title")} maxLength={200} aria-label="제목" disabled={busy} />
      </label>
      <label className="block space-y-1 text-xs font-medium">
        본문
        <Textarea rows={8} value={form.body} onChange={set("body")} aria-label="본문" disabled={busy} />
      </label>
      <div className="flex flex-wrap gap-3">
        <label className="space-y-1 text-xs font-medium">
          종류
          <NativeSelect value={form.kind} onChange={set("kind")} aria-label="종류" disabled={busy || refine}>
            {KINDS.map(([v, t]) => (
              <NativeSelectOption key={v} value={v}>
                {t}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
        <label className="space-y-1 text-xs font-medium">
          우선순위
          <NativeSelect value={form.priority} onChange={set("priority")} aria-label="우선순위" disabled={busy}>
            {PRIORITIES.map((v) => (
              <NativeSelectOption key={v} value={v}>
                {v}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
      </div>
      <div className="flex justify-end">
        <Button type="button" className="rounded-full" disabled={busy || form.title.trim() === ""} onClick={() => void commit()} data-testid="work-commit">
          <Send aria-hidden="true" />
          {refine ? "같은 이슈에 저장" : "위임"}
        </Button>
      </div>
    </div>
  );
}
