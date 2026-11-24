import { useId, type ReactNode } from "react";
import { ArrowRight, Check } from "lucide-react";
import { Button } from "./ui/button";

type NextAction = { label: string; onClick: () => void; reason?: string; note?: string };
type BackAction = { label: string; onClick: () => void; disabled?: boolean };

export function ConnectWizard({ steps, step, title, description, children, next, back }: {
  steps: readonly string[];
  step: number;
  title?: string;
  description?: ReactNode;
  children?: ReactNode;
  next?: NextAction;
  back?: BackAction;
}) {
  const reasonId = useId();
  const headingId = useId();
  const nextHint = next?.reason ?? next?.note;
  return (
    <div className="@container min-w-0">
      <div className="grid min-w-0 gap-7 @[900px]:grid-cols-[200px_minmax(0,720px)]">
        <ol aria-label="단계" className="hidden space-y-0.5 @[900px]:block">
          {steps.map((name, i) => (
            <li key={name} aria-current={step === i + 1 ? "step" : undefined}
              className={step === i + 1
                ? "flex items-center gap-2.5 rounded-md bg-accent px-2.5 py-2 text-sm font-medium text-accent-foreground"
                : "flex items-center gap-2.5 px-2.5 py-2 text-sm text-muted-foreground"}>
              <span className={`grid size-6 shrink-0 place-items-center rounded-full border text-xs ${i + 1 < step
                ? "border-ok bg-ok text-background" : i + 1 === step ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground"}`}>
                {i + 1 < step ? <><Check className="size-4" aria-hidden /><span className="sr-only">완료</span></> : i + 1}
              </span>
              {name}
            </li>
          ))}
        </ol>
        <div className="space-y-2 @[900px]:hidden">
          <p aria-current="step" className="text-[13px] text-muted-foreground">{step}/{steps.length} · {steps[step - 1]}</p>
          <div aria-hidden className="flex gap-1">
            {steps.map((name, i) => <span key={name} className={`h-1 min-w-0 flex-1 rounded ${i + 1 < step ? "bg-ok" : i + 1 === step ? "bg-primary" : "bg-[var(--track-line)]"}`} />)}
          </div>
        </div>
        <section aria-labelledby={title ? headingId : undefined} aria-label={title ? undefined : steps[step - 1]} className="grid min-w-0 content-start gap-5">
          {(title || description) && <div>
            {title && <h2 id={headingId} tabIndex={-1} className="text-lg leading-[26px] font-semibold break-words">{title}</h2>}
            {description && <p className="mt-1 text-sm text-pretty text-muted-foreground">{description}</p>}
          </div>}
          {children}
          {(back || next) && (
            <div className="grid gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                {back && <Button type="button" variant="ghost" onClick={back.onClick} disabled={back.disabled}>{back.label}</Button>}
                {next && <Button type="button" className="ml-auto disabled:text-muted-foreground disabled:opacity-100" variant={next.reason ? "outline" : "default"}
                  disabled={!!next.reason} aria-describedby={nextHint ? reasonId : undefined} onClick={next.onClick}>
                  {next.label} <ArrowRight aria-hidden />
                </Button>}
              </div>
              {nextHint && <p id={reasonId} className="text-right text-[13px] text-muted-foreground">{nextHint}</p>}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
