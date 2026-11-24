import { useId, type ReactNode } from "react";
import { Field, fieldAria } from "@/components/common";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";

type Common = { id?: string; label: string; value: string; onChange: (v: string) => void; help?: ReactNode; error?: string; required?: boolean };
export function ServerInput({ id, label, value, onChange, help, error, required, type = "text", placeholder, secretKey = false, keepHelpOnError = false }: Common & {
  type?: string; placeholder?: string; secretKey?: boolean; keepHelpOnError?: boolean;
}) {
  const localId = useId();
  const htmlFor = id ?? localId;
  const keepHelp = keepHelpOnError && error && help;
  const props = {
    ...fieldAria(htmlFor, { help, error, required }), value, placeholder, autoComplete: "off",
    ...(keepHelp ? { "aria-describedby": `${htmlFor}-error ${htmlFor}-help` } : {}),
    onChange: (event: { currentTarget: { value: string } }) => onChange(event.currentTarget.value),
  };
  return (
    <Field label={label} htmlFor={htmlFor} help={keepHelp ? undefined : help} error={error} required={required}>
      {secretKey ? <Textarea {...props} spellCheck={false} /> : <Input {...props} type={type} />}
      {keepHelp && <p id={`${htmlFor}-help`} className="text-xs text-pretty text-muted-foreground">{help}</p>}
    </Field>
  );
}
export function ServerChoice({ id, label, value, onChange, help, error, required, options, disabled }: Common & {
  options: readonly (readonly [string, string])[]; disabled?: boolean;
}) {
  const localId = useId();
  const htmlFor = id ?? localId;
  return (
    <Field label={label} htmlFor={htmlFor} help={help} error={error} required={required}>
      <NativeSelect {...fieldAria(htmlFor, { help, error, required })} className="w-full"
        value={value} disabled={disabled} onChange={event => onChange(event.currentTarget.value)}>
        {options.map(([key, text]) => <NativeSelectOption key={key} value={key}>{text}</NativeSelectOption>)}
      </NativeSelect>
    </Field>
  );
}
