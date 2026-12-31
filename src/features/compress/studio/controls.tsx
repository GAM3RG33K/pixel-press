import { useId, type ReactNode } from "react";
import { ChevronRight, ChevronsUpDown } from "lucide-react";

import { cn } from "@/lib/utils";

/** macOS-style segmented control (radio group). */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: T;
  options: { id: T; label: string; hint?: string }[];
  onChange: (next: T) => void;
  disabled?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="grid auto-cols-fr grid-flow-col gap-0.5 rounded-lg bg-secondary/70 p-0.5">
      {options.map((option) => {
        const active = option.id === value;
        return (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={active}
            title={option.hint}
            disabled={disabled}
            onClick={() => onChange(option.id)}
            className={cn(
              "h-8 rounded-md text-[13px] font-medium transition-colors disabled:opacity-50",
              active
                ? "bg-accent text-foreground shadow-[0_1px_2px_oklch(0_0_0/0.35),inset_0_0.5px_0_oklch(1_0_0/0.08)]"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** Label on the left, compact native select on the right. */
export function SettingRow<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  note,
}: {
  label: string;
  value: T;
  options: { id: T; label: string }[];
  onChange: (next: T) => void;
  disabled?: boolean;
  note?: string;
}) {
  const id = useId();
  return (
    <div className="flex min-h-10 items-center justify-between gap-3 py-1">
      <label htmlFor={id} className="text-[13px] text-muted-foreground">
        {label}
      </label>
      {note ? (
        <span className="text-[13px] text-muted-foreground/80">{note}</span>
      ) : (
        <div className="relative min-w-0">
          <select
            id={id}
            value={value}
            disabled={disabled}
            onChange={(event) => onChange(event.target.value as T)}
            className="max-w-52 cursor-default appearance-none truncate rounded-md bg-transparent py-1 pl-2 pr-6 text-right text-[13px] font-medium text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 [&>option]:bg-popover"
          >
            {options.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
          <ChevronsUpDown className="pointer-events-none absolute right-1 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
        </div>
      )}
    </div>
  );
}

/** Read-only label/value row. */
export function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-10 items-center justify-between gap-3 py-1">
      <span className="text-[13px] text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate text-right text-[13px] font-medium">{children}</span>
    </div>
  );
}

/** Native <details> disclosure with a chevron that turns. */
export function Disclosure({
  title,
  children,
  defaultOpen,
}: {
  title: string;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  return (
    <details className="group" {...(defaultOpen ? { open: true } : {})}>
      <summary className="flex cursor-default list-none items-center gap-2 rounded-md py-2 text-[13px] font-medium text-foreground/90 hover:text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden />
        {title}
      </summary>
      <div className="flex flex-col gap-4 pb-2 pt-2">{children}</div>
    </details>
  );
}
