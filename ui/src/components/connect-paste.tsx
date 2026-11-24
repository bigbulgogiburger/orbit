import { cloneElement, useRef, useState, type ClipboardEvent, type ComponentProps, type FocusEvent, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import type { PasteParser, PastePlan } from "@/lib/connect-paste-fields";
import { pasteError } from "@/lib/paste-connect";

type InputField = HTMLInputElement | HTMLTextAreaElement;
type Change = { field: string; before: string; after: string };
type Preview = { field: string; text: string; changes: Change[] };
type Values = Readonly<Record<string, string | boolean>>;

export function useConnectPaste(
  values: Values, apply: (fields: Record<string, string>) => void,
  labels: Readonly<Record<string, string>>, defaults: Values = {},
) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const touched = useRef(new Set<string>());
  const focused = useRef<{ field: string; value: string } | null>(null);
  const current = (field: string) => String(values[field] ?? "");
  const reset = () => { touched.current.clear(); focused.current = null; setPreview(null); };
  const edit = (field: string) => {
    touched.current.add(field);
    setPreview(prev => prev && { ...prev, changes: prev.changes.filter(change => change.field !== field) });
  };

  const show = (field: string, plan: PastePlan, replace: boolean, before: string) => {
    const changes: Change[] = [];
    const filled: string[] = [];
    const different: string[] = [];
    for (const [key, after] of Object.entries(plan.fields)) {
      const value = current(key);
      const label = labels[key] ?? key;
      if (key === field && replace) {
        if (value !== after) changes.push({ field: key, before, after });
        filled.push(label);
      } else if (value === after) filled.push(label);
      else if (!value.trim() || (!touched.current.has(key) && value === defaults[key])) {
        changes.push({ field: key, before: value, after });
        filled.push(label);
      } else different.push(label);
    }
    if (changes.length) apply(Object.fromEntries(changes.map(change => [change.field, change.after])));
    const messages = [];
    if (filled.length) messages.push(`이렇게 알아들었어요: ${filled.join(" · ")}`);
    if (different.length) messages.push(`${different.join(" · ")} 값이 달라요. 입력한 값을 유지했어요.`);
    const text = messages.concat(plan.notes).join(" ");
    setPreview({ field, text, changes });
  };
  const undo = () => {
    if (!preview) return;
    const original = preview.changes.filter(change => current(change.field) === change.after);
    apply(Object.fromEntries(original.map(change => [change.field, change.before])));
    setPreview(null);
  };
  const insert = (field: string, text: string, parse: PasteParser) => {
    if (text) show(field, parse(text) ?? { fields: {}, notes: ["붙여 넣은 글을 알아보지 못했어요. 이 칸에 맞는 값을 넣어 주세요."] }, false, "");
  };
  const bind = (field: string, parse: PasteParser) => ({
    onFocus: () => { focused.current = { field, value: current(field) }; },
    onPaste: (e: ClipboardEvent<InputField>) => {
      const text = e.clipboardData.getData("text/plain");
      if (!text) return;
      e.preventDefault();
      insert(field, text, parse);
    },
    onBlur: (e: FocusEvent<InputField>) => {
      const text = e.currentTarget.value;
      // A plain, unchanged value needs no additional announcement.
      if (!text || focused.current?.value === text) return;
      const plan = parse(text);
      if (!plan || (!plan.notes.length && Object.keys(plan.fields).length === 1 && plan.fields[field] === text)) return;
      const origin = focused.current?.field === field ? focused.current.value : "";
      show(field, plan, true, origin);
    },
  });
  const guard = (field: string, text: string, parse: PasteParser, stripCredentials = false) => {
    if (!pasteError(text) && !stripCredentials) return false;
    const plan = parse(text) ?? { fields: {}, notes: ["Jenkins 주소를 다시 적어 주세요. 주소에 든 로그인 정보는 지웠어요."] };
    if (!(field in plan.fields)) apply({ [field]: "" });
    show(field, plan, true, "");
    return true;
  };
  return { bind, insert, guard, edit, reset, preview, undo };
}

export function ConnectPastePreview({ field, paste }: { field: string; paste: ReturnType<typeof useConnectPaste> }) {
  const view = paste.preview;
  if (!view?.text || view.field !== field) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span role="status">{view.text}</span>
      {view.changes.length > 0 && <Button type="button" variant="ghost" size="sm" onClick={paste.undo}>되돌리기</Button>}
    </div>
  );
}

export function ConnectPasteInput({ input, field, parse, values, apply, labels }: {
  input: ReactElement<ComponentProps<"input">>;
  field: string;
  parse: PasteParser;
  values: Values;
  apply: (fields: Record<string, string>) => void;
  labels: Readonly<Record<string, string>>;
}) {
  const paste = useConnectPaste(values, apply, labels);
  return (
    <>
      {cloneElement(input, {
        ...paste.bind(field, parse),
        onChange: (e) => {
          if (paste.guard(field, e.target.value, parse)) return;
          paste.edit(field);
          input.props.onChange?.(e);
        },
      })}
      <ConnectPastePreview field={field} paste={paste} />
    </>
  );
}
