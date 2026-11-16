/**
 * IntentBar — the natural-language intent row for every encode surface.
 *
 * Visibility rule: the input and "Run intent" button render only when the
 * on-device LLM (SmolLM2-360M) is downloaded and ready. Without it, the bar
 * degrades to a single line inviting the user to enable Local AI — the intent
 * machinery simply isn't available otherwise (rather than showing a button that
 * would always fail).
 *
 * Regular users get the same layout with read-only chip answers via the parent
 * (chips = the AI's suggested plan, tap to apply). Advanced users edit the plan
 * table directly (PlanReview handles that).
 */

import { Zap, Loader2, BrainCircuit } from "lucide-react";

import { cn } from "@/lib/utils";
import type { PRESETS } from "@/lib/workflow";

export interface IntentBarProps {
  status: "checking" | "ready" | "absent";
  value: string;
  onChange: (value: string) => void;
  presets: typeof PRESETS;
  activePresetId: string | null;
  onPresetClick: (preset: (typeof PRESETS)[number]) => void;
  /** Runs the LLM on the current intent text and applies the plan. */
  onRunIntent: () => void;
  running: boolean;
  /** Short description of what the AI decided (or a failure). Empty when idle. */
  aiNote: string | null;
  /** AI-suggested chips for regular users; tap to apply. */
  chips: { id: string; label: string; onClick: () => void }[];
  /** Extra hint text pinned under the chips. */
  hint?: string | null;
  /** Hide the input when there's nothing to probe yet. */
  disabled?: boolean;
}

export function IntentBar({
  status,
  value,
  onChange,
  presets,
  activePresetId,
  onPresetClick,
  onRunIntent,
  running,
  aiNote,
  chips,
  hint,
  disabled = false,
}: IntentBarProps) {
  const llmReady = status === "ready";

  if (status === "checking") {
    return (
      <div className="press-paper rounded-xl p-4">
        <p className="text-[11px] text-muted-foreground">Checking Local AI…</p>
      </div>
    );
  }

  return (
    <div className="press-paper rounded-xl p-4">
      {llmReady ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="intent-bar" className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Your goal (optional)
            </label>
            <span className="text-[10px] text-muted-foreground/80">Local AI picks the plan — nothing uploads.</span>
          </div>
          <div className="mt-2 flex flex-wrap items-stretch gap-2">
            <input
              id="intent-bar"
              value={value}
              onChange={(event) => onChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && value.trim() && !running && !disabled) {
                  event.preventDefault();
                  onRunIntent();
                }
              }}
              placeholder='e.g. "hero background under 5MB, no audio" or "social media 1080p"'
              disabled={disabled || running}
              className="min-w-0 flex-1 rounded-md border border-border bg-background/60 px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring disabled:opacity-50"
            />
            <button
              type="button"
              onClick={onRunIntent}
              disabled={!value.trim() || running || disabled}
              className="inline-flex items-center gap-1.5 rounded-md border border-primary/40 bg-primary/10 px-3 text-xs font-medium text-primary transition-colors hover:bg-primary/20 disabled:opacity-40"
            >
              {running ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Zap className="size-3.5" aria-hidden />}
              {running ? "Thinking…" : "Run intent"}
            </button>
          </div>
        </>
      ) : (
        <p className="flex items-center gap-2 text-[11px] text-muted-foreground">
          <BrainCircuit className="size-4 shrink-0 text-muted-foreground/70" aria-hidden />
          <span>
            Plain-language goals need the on-device model — enable Local AI in{" "}
            <strong className="text-foreground">Settings → Engine</strong>. Quick presets below work instantly.
          </span>
        </p>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {presets.map((preset) => (
          <button
            key={preset.id}
            type="button"
            onClick={() => onPresetClick(preset)}
            disabled={disabled}
            className={cn(
              "rounded-full border px-3 py-1.5 text-xs transition-colors",
              activePresetId === preset.id
                ? "border-primary/60 bg-primary/15 text-primary"
                : "border-border bg-card/40 text-muted-foreground hover:text-foreground",
              disabled && "opacity-50",
            )}
            title={preset.description}
          >
            {preset.label}
          </button>
        ))}
      </div>

      {chips.length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {chips.map((chip) => (
            <button
              key={chip.id}
              type="button"
              onClick={chip.onClick}
              className="rounded-md border border-info/40 bg-info/10 px-2 py-1 text-[10.5px] text-info transition-colors hover:bg-info/20"
            >
              {chip.label}
            </button>
          ))}
        </div>
      ) : null}

      {aiNote ? (
        <p className="mt-2 flex items-center gap-1.5 text-[11px] text-info">
          <BrainCircuit className="size-3.5 shrink-0" aria-hidden />
          <span>{aiNote}</span>
        </p>
      ) : null}
      {hint ? <p className="mt-1.5 text-[11px] text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
