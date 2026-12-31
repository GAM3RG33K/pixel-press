import { useEffect, useRef, useState } from "react";
import { FileVideo } from "lucide-react";

import { cn } from "@/lib/utils";

export interface PreviewSource {
  /** URL the webview can load (asset protocol or blob URL). */
  src: string;
  label: string;
}

/**
 * Media-first preview. Shows the original, and once a copy exists, lets the
 * user flip between Original and Compressed at the same playhead.
 * Formats the webview can't decode (MKV, AVI, some codecs) fall back to a
 * placeholder — compression is unaffected.
 */
export function MediaPreview({
  original,
  compressed,
  caption,
}: {
  original: PreviewSource | null;
  compressed?: PreviewSource | null;
  /** Shown in the placeholder when no preview can play. */
  caption?: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [showing, setShowing] = useState<"original" | "compressed">("original");
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  const resumeRef = useRef<{ time: number; playing: boolean } | null>(null);

  // A fresh copy flips the view to it; clearing it flips back.
  useEffect(() => {
    setShowing(compressed ? "compressed" : "original");
  }, [compressed?.src]);

  const active = showing === "compressed" && compressed ? compressed : original;
  const activeFailed = active ? failed[active.src] === true : true;

  const flip = (next: "original" | "compressed") => {
    if (next === showing) return;
    const video = videoRef.current;
    if (video) resumeRef.current = { time: video.currentTime, playing: !video.paused };
    setShowing(next);
  };

  return (
    <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-xl bg-black/60 ring-1 ring-border/60">
      {active && !activeFailed ? (
        <video
          key={active.src}
          ref={videoRef}
          src={active.src}
          controls
          playsInline
          preload="metadata"
          className="size-full object-contain"
          onLoadedMetadata={(event) => {
            const resume = resumeRef.current;
            if (!resume) return;
            resumeRef.current = null;
            event.currentTarget.currentTime = resume.time;
            if (resume.playing) void event.currentTarget.play().catch(() => undefined);
          }}
          onError={() => setFailed((prev) => ({ ...prev, [active.src]: true }))}
        />
      ) : (
        <div className="flex max-w-sm flex-col items-center px-6 text-center">
          <FileVideo className="size-10 text-muted-foreground/70" strokeWidth={1.4} aria-hidden />
          <p className="mt-3 text-sm font-medium text-foreground/90">
            {active ? "Preview isn’t available for this format" : "No preview yet"}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {caption ?? "Compression still works — the preview is just for checking."}
          </p>
        </div>
      )}

      {compressed ? (
        <div
          role="radiogroup"
          aria-label="Preview"
          className="absolute left-3 top-3 flex gap-0.5 rounded-lg bg-black/55 p-0.5 text-xs font-medium backdrop-blur-md"
        >
          {(["original", "compressed"] as const).map((id) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={showing === id}
              onClick={() => flip(id)}
              className={cn(
                "rounded-md px-2.5 py-1 transition-colors",
                showing === id ? "bg-white/15 text-white" : "text-white/65 hover:text-white",
              )}
            >
              {id === "original" ? "Original" : "Compressed"}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
