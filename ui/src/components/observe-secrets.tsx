import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ActionButton, Notice, Tone } from "@/components/common";
import { api, ApiError, del, enc } from "@/lib/api";
import { secretDeleteConfirm } from "@/lib/confirm";

export type SecretPresence = Partial<Record<
  "password" | "key" | "passphrase" | "access-id" | "secret-key", boolean | null
>>;
export type SecretProblems = Partial<Record<keyof SecretPresence, string>>;
export type VaultStatus = { ok: boolean; reason?: string };
const labels = {
  password: "SSH 비밀번호", key: "개인 키 내용", passphrase: "키 암호",
  "access-id": "접근 키 ID", "secret-key": "비밀 접근 키",
};

const needsSshUser = (e: unknown): e is ApiError => e instanceof ApiError && (e.detail as { field?: string } | undefined)?.field === "user";

function SecretEditor({ sourceId, field, present, ready, reload, fixSshUser }: {
  sourceId: string;
  field: keyof SecretPresence;
  present: boolean | null;
  ready: boolean;
  reload: () => void;
  fixSshUser: () => void;
}) {
  const inputId = useId();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const pending = useRef(false);
  const path = `/api/observe/sources/${enc(sourceId)}/secret`;
  const ask = secretDeleteConfirm(labels[field]);
  const save = async () => {
    if(pending.current||!ready)return;
    pending.current=true;
    setSaved(false);
    const secret = value;
    setValue("");
    setBusy(true);
    setError("");
    try {
      await api("PUT", path, { field, value: secret });
      setSaved(true);
      setEditing(false);
      reload();
    } catch (e) {
      if (needsSshUser(e)) { setError(e.message); fixSshUser(); }
      else setError("저장하지 못했어요 - 시크릿 저장소 상태를 확인한 뒤 다시 입력해 주세요");
    } finally { pending.current=false; setBusy(false); }
  };
  return (
    <div className="min-w-0 space-y-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span>{labels[field]}</span>
        <Tone tone={present ? "ok" : "warn"}>
          {present === null ? "확인 불가" : present ? "있음" : "없음"}
        </Tone>
        {!editing && (
          <Button type="button" variant="ghost" size="sm" disabled={!ready}
            aria-label={`${labels[field]} ${present !== false ? "바꾸기" : "넣기"}`}
            onClick={() => { setError(""); setSaved(false); setEditing(true); }}>
            {present !== false ? "바꾸기" : "넣기"}
          </Button>
        )}
        {present && (
          <ActionButton variant="ghost" size="xs" disabled={busy} disabledReason="저장하는 중이에요" danger
            confirmTitle={ask.title} confirm={ask.body} confirmLabel={ask.label}
            onAct={async () => {
              try { return await del(`${path}?field=${field}`); }
              catch (e) { if (needsSshUser(e)) fixSshUser(); throw e; }
            }} after={reload}>
            지우기
          </ActionButton>
        )}
      </div>
      {editing && (
        <form className="grid min-w-0 gap-2" onSubmit={(e) => {
          e.preventDefault(); void save();
        }}>
          <label htmlFor={inputId}>{labels[field]} 새 값</label>
          {field === "key" ? (
            <Textarea id={inputId} required autoFocus autoComplete="off"
              value={value} onChange={(e) => setValue(e.target.value)} />
          ) : (
            <Input id={inputId} required autoFocus type="password"
              autoComplete="new-password" value={value}
              onChange={(e) => setValue(e.target.value)} />
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={busy || !ready}>
              {busy ? "저장 중…" : "저장"}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy}
              onClick={() => { setValue(""); setEditing(false); setError(""); }}>
              취소
            </Button>
          </div>
        </form>
      )}
      {error && <p role="alert" className="break-words text-destructive">{error}</p>}
      {saved && <p role="status" className="text-xs text-muted-foreground">저장했어요</p>}
    </div>
  );
}

export function ObserveSecrets({ sourceId, present, problems, vault, reload, fixSshUser }: {
  sourceId: string;
  present: SecretPresence;
  problems?: SecretProblems;
  vault: VaultStatus | undefined;
  reload: () => void;
  fixSshUser: () => void;
}) {
  const fields = Object.keys(present) as (keyof SecretPresence)[];
  if (!fields.length) return null;
  return (
    <div className="min-w-0 space-y-3 rounded-lg border p-3">
      <p className="text-sm">OS 자격 증명 저장소 · 전체 owner 만 바꿀 수 있어요</p>
      {!vault?.ok && (
        <Notice tone="warn">
          시크릿 저장소 준비 안 됨: {vault?.reason ?? "시크릿 저장소 상태 확인 중"}
        </Notice>
      )}
      {fields.map((field) => (
        <div key={field} className="space-y-1">
          <SecretEditor sourceId={sourceId} field={field}
            present={present[field] ?? null} ready={vault?.ok === true}
            reload={reload} fixSshUser={fixSshUser} />
          {present[field] === null && (
            <p className="break-words text-xs text-muted-foreground">
              {problems?.[field] === "vault_read_failed"
                ? "시크릿 저장소 항목을 읽지 못했어요. 시크릿 저장소 상태를 확인한 뒤 다시 시도하세요."
                : "시크릿 저장소 항목의 상태를 확인하지 못했어요."}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}
