import { useEffect, useState } from "react";
import { CircleHelp, X } from "lucide-react";

import { SettingsDrawer } from "@/components/settings-drawer";
import { TasksTray } from "@/components/tasks-tray";
import { DiagnosticsFab } from "@/features/diagnostics/DiagnosticsFab";
import { isTauri, releaseFlavor } from "@/lib/tauri";

const KEY_MAP: { keys: string; action: string }[] = [
  { keys: "1", action: "Single-file press (compress one video)" },
  { keys: "2", action: "Folder shrink (batch one folder)" },
  { keys: "?", action: "Toggle this keyboard map" },
  { keys: "Esc", action: "Close overlays and drawers" },
];

function HelpDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "?") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center" role="dialog" aria-modal="true" aria-label="Keyboard map">
      <button type="button" aria-label="Close help" className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div className="relative w-[min(420px,calc(100vw-2rem))] rounded-2xl border border-press-paper-edge bg-press-paper p-5 shadow-[0_16px_48px_oklch(0_0_0/0.5)]">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold tracking-tight">Keyboard map</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>
        <dl className="mt-4 divide-y divide-border/60">
          {KEY_MAP.map(({ keys, action }) => (
            <div key={keys} className="flex items-center justify-between gap-4 py-2 text-xs">
              <kbd className="rounded-md border border-border bg-background px-2 py-1 font-mono text-[11px]">{keys}</kbd>
              <span className="text-right text-muted-foreground">{action}</span>
            </div>
          ))}
        </dl>
        <p className="mt-4 text-[11px] text-muted-foreground">
          Everything is encoded on this device — no uploads, no telemetry.
        </p>
      </div>
    </div>
  );
}

/** macOS overlay titlebar: traffic lights sit over the left inset. */
const IS_MAC = typeof navigator !== "undefined" && /Macintosh|Mac OS X/.test(navigator.userAgent);

/**
 * Unified window titlebar. The whole bar is a drag region (native overlay
 * titlebar on macOS); interactive children opt out automatically because
 * Tauri only starts a drag when the pointer target itself carries the attribute.
 */
export function Header({ onNavigate }: { onNavigate?: (flow: "home" | "single" | "folder") => void }) {
  const [helpOpen, setHelpOpen] = useState(false);
  const [flavor, setFlavor] = useState<"dev" | "prod" | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    releaseFlavor().then(setFlavor).catch(() => undefined);
  }, []);

  // Global keyboard map: 1 / 2 / ?
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "?") {
        setHelpOpen((v) => !v);
        return;
      }
      if (event.key === "1") onNavigate?.("single");
      if (event.key === "2") onNavigate?.("folder");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onNavigate]);

  return (
    <header
      data-tauri-drag-region
      className="relative z-40 flex h-11 shrink-0 items-center border-b border-border/70 bg-titlebar px-3"
    >
      {/* Left: room for the traffic lights on macOS. */}
      <div data-tauri-drag-region className={IS_MAC ? "w-[72px] shrink-0" : "w-2 shrink-0"} />

      <div data-tauri-drag-region className="pointer-events-none absolute inset-x-0 flex items-center justify-center gap-2">
        <img src="/icon.svg" alt="" width={20} height={20} className="size-5 rounded-[5px]" aria-hidden />
        <span className="text-[13px] font-semibold tracking-tight">pixel-press</span>
        {flavor === "dev" ? (
          <span
            className="rounded px-1.5 py-px text-[10px] font-medium uppercase tracking-wide text-primary ring-1 ring-primary/35"
            title="Development build"
          >
            dev
          </span>
        ) : null}
      </div>

      <div data-tauri-drag-region className="flex-1" />

      <div className="relative flex items-center gap-1">
        <TasksTray onNavigate={() => onNavigate?.("home")} />
        <DiagnosticsFab />
        <button
          type="button"
          onClick={() => setHelpOpen((v) => !v)}
          aria-label="Keyboard shortcuts"
          aria-expanded={helpOpen}
          title="Keyboard shortcuts (?)"
          className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <CircleHelp className="size-4" aria-hidden />
        </button>
        <SettingsDrawer />
      </div>
      <HelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
    </header>
  );
}
