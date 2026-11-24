import { useId, useState } from "react";
import { Field, fieldAria } from "@/components/common";
import { Textarea } from "@/components/ui/textarea";
import { findHostFingerprints } from "@/lib/paste-connect";

export function fingerprintPreview(fingerprint: string): string {
  const end = fingerprint.startsWith("SHA256:") ? 19 : 12;
  return fingerprint.length <= end + 6 ? fingerprint : `${fingerprint.slice(0, end)}…${fingerprint.slice(-6)}`;
}

export function FingerprintMatch({ algorithm, fingerprint, onCompared }: {
  algorithm: string;
  fingerprint: string;
  onCompared: (result: "same" | "different" | null) => void;
}) {
  const id = useId();
  const [note, setNote] = useState("");
  const help = <>서버 관리자에게 값을 받거나 서버에서 <code>ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code>로 확인해요.
    {" "}EC2 콘솔에서는 인스턴스를 고른 뒤 작업 → 모니터링 및 문제 해결 → 시스템 로그 가져오기에서 복사해요.</>;
  const compare = (text: string) => {
    if (!text.trim()) return;
    const found = findHostFingerprints(text);
    const usable = found && !("error" in found)
      ? found.fingerprints.filter(value => value.algorithm === algorithm || value.algorithm === null) : [];
    const unique = [...new Set(usable.map(value => value.fingerprint))];
    if (unique.length === 1) {
      const same = unique[0] === fingerprint;
      onCompared(same ? "same" : "different");
      setNote(same ? "같아요. 붙여 넣은 값과 서버가 보낸 값이 같아요." : "값이 달라요. 대조할 값을 다시 붙여 넣을 수 있어요.");
    } else {
      // An unparseable comparison never clears a known mismatch or permits confirmation.
      setNote(found && "error" in found ? "지문 줄만 붙여 넣어 주세요. 붙인 글은 지웠어요."
        : found?.legacyMd5 ? "옛 형식(MD5) 지문이에요. 서버에서 ssh-keygen -lf로 SHA256 지문을 받아 주세요."
        : unique.length > 1 ? "같은 종류의 지문이 여러 개예요. 한 줄만 붙여 넣어 주세요."
        : `같은 종류의 지문이 없어요. 서버가 보낸 것은 ${algorithm}예요.`);
    }
  };
  return (
    <details className="space-y-2">
      <summary className="min-h-6 cursor-pointer text-xs font-medium text-primary">더 확실히 확인하기 (선택)</summary>
      <p className="font-mono text-xs [overflow-wrap:anywhere]">{algorithm} · {fingerprint}</p>
      <Field label="서버 관리자나 AWS 가 알려 준 지문" htmlFor={id} help={help}>
        <Textarea {...fieldAria(id, { help })} className="min-h-0 w-full font-mono text-xs"
          rows={3} value="" placeholder="SHA256:… 한 줄, 또는 AWS 시스템 로그를 통째로"
          onPaste={event => { event.preventDefault(); compare(event.clipboardData.getData("text/plain")); }}
          onChange={event => compare(event.currentTarget.value)} spellCheck={false} autoComplete="off" />
        <span className="text-xs" role="status">{note}</span>
      </Field>
    </details>
  );
}
