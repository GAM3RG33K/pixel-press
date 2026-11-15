import { BrainCircuit, Cpu } from "lucide-react";

import { cn } from "@/lib/utils";

export interface StatusPillProps {
  className?: string;
}

export function StatusPill({ className }: StatusPillProps) {
  return (
    <div
      className={cn(
        "inline-flex items-center gap-2 rounded-full border border-press-paper-edge bg-press-paper px-2.5 py-1 text-[11px] text-muted-foreground",
        className,
      )}
      aria-label="Engine and AI status"
    >
      <span
        className="inline-flex items-center gap-1.5 whitespace-nowrap"
        title="Encoding runs natively on this device via your downloaded FFmpeg."
      >
        <span className="size-1.5 rounded-full bg-success" aria-hidden />
        <Cpu className="size-3.5" aria-hidden />
        <span>Native FFmpeg</span>
      </span>

      <span className="h-3 w-px bg-border" aria-hidden />

      <span
        className="inline-flex items-center gap-1.5 whitespace-nowrap"
        title="Deterministic rule engine by default; optional on-device AI can be enabled in Settings."
      >
        <span className="size-1.5 rounded-full bg-info" aria-hidden />
        <BrainCircuit className="size-3.5" aria-hidden />
        <span>Rule Mode · On-device AI optional</span>
      </span>
    </div>
  );
}
