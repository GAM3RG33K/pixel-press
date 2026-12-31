import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Files, Loader2, XCircle } from "lucide-react";

import { Button } from "@/components/ui/button";

import { diag } from "@/lib/diagnostics";
import { tauriApi } from "@/lib/tauri";

const VIDEO_EXTENSION = /\.(mp4|webm|mov|mkv|avi|m4v)$/i;

function mimeFromName(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "mp4":
    case "m4v":
      return "video/mp4";
    case "webm":
      return "video/webm";
    case "mov":
      return "video/quicktime";
    case "mkv":
      return "video/x-matroska";
    case "avi":
      return "video/x-msvideo";
    default:
      return "video/mp4";
  }
}

export type PressRoute =
  | { kind: "single"; file: File; path?: string; sizeBytes?: number }
  | { kind: "folder"; files: File[]; tauriPath?: string; tauriPaths?: string[] };

/**
 * Unified drop surface: one video routes to the single-file flow, a folder or
 * multiple videos route to the folder flow. Infers intent — no tabs, no modes.
 *
 * Native-only: drops and picks arrive as paths over the native bridge.
 */
export function PressDropZone({ onRoute, footer }: { onRoute: (route: PressRoute) => void; footer?: ReactNode }) {
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const flashNotice = useCallback((message: string) => {
    setNotice(message);
    window.setTimeout(() => setNotice(null), 4200);
  }, []);

  /** Video paths (already scope-granted) → single or folder flow. */
  const routeVideos = useCallback(async (videos: string[]) => {
    if (videos.length > 1) {
      onRoute({ kind: "folder", files: [], tauriPaths: videos });
      return;
    }
    const only = videos[0];
    if (!only) return;
    const name = only.split(/[/\\]/).pop() ?? "video.mp4";
    let sizeBytes = 0;
    try {
      const stat = await (await import("@tauri-apps/plugin-fs")).stat?.(only);
      sizeBytes = Number(stat?.size ?? 0);
    } catch {
      sizeBytes = 0;
    }
    const placeholder = new File([], name, { type: mimeFromName(name) });
    onRoute({ kind: "single", file: placeholder, path: only, sizeBytes });
  }, [onRoute]);

  const pickFolder = useCallback(() => {
    tauriApi.pickFolder().then((dir) => {
      if (dir) onRoute({ kind: "folder", files: [], tauriPath: dir });
    }).catch((error: unknown) => {
      diag.error("press", "folder pick failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }, [onRoute]);

  const pickVideos = useCallback(() => {
    tauriApi.pickVideos().then(async (paths) => {
      if (paths.length === 0) return;
      setBusy(true);
      try {
        await routeVideos(paths);
      } finally {
        setBusy(false);
      }
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      diag.error("press", `video pick failed: ${message}`);
      flashNotice(`Couldn't open that file: ${message}`);
    });
  }, [routeVideos, flashNotice]);

  // Native drops carry paths, not File objects. Directories route to the folder flow.
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;

    (async () => {
      const { getCurrentWebview } = await import("@tauri-apps/api/webview");
      const off = await getCurrentWebview().onDragDropEvent((event) => {
        if (cancelled) return;
        const payload = event.payload;
        if (payload.type === "over" || payload.type === "enter") {
          setDragging(true);
          return;
        }
        if (payload.type === "leave") {
          setDragging(false);
          return;
        }
        if (payload.type !== "drop") return;
        setDragging(false);
        const paths: string[] = payload.paths ?? [];
        diag.info("press", "native drop received", { count: paths.length, paths });

        void (async () => {
          const dirs: string[] = [];
          const videos: string[] = [];
          for (const p of paths) {
            if (VIDEO_EXTENSION.test(p)) {
              videos.push(p);
              continue;
            }
            try {
              const entries = await tauriApi.fsReadDir(p);
              if (Array.isArray(entries)) {
                const nested = entries.filter((e) => e.kind === "file" && VIDEO_EXTENSION.test(e.path));
                if (nested.length > 0) dirs.push(p);
              }
            } catch {
              diag.warn("press", "dropped path is not a readable directory", { path: p });
            }
          }

          if (dirs.length > 0) {
            onRoute({ kind: "folder", files: [], tauriPath: dirs[0]! });
            return;
          }
          if (videos.length === 0) {
            flashNotice("No supported video in that drop. Use MP4, MOV, WebM, MKV or AVI.");
            return;
          }
          setBusy(true);
          try {
            const { invoke } = await import("@tauri-apps/api/core");
            for (const p of videos) {
              await invoke("allow_file_path", { path: p });
            }
            await routeVideos(videos);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            diag.error("press", `failed to handle native drop: ${message}`);
            flashNotice(`Couldn't open the dropped file: ${message}`);
          } finally {
            setBusy(false);
          }
        })();
      });
      unlisten = off;
    })().catch((error) => {
      diag.error("press", `drag-drop listener failed to start: ${error instanceof Error ? error.message : String(error)}`);
    });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [onRoute, flashNotice, routeVideos]);

  return (
    <section
      aria-label="Add videos"
      aria-busy={busy}
      className={[
        "relative flex h-full w-full flex-col items-center justify-center rounded-2xl border-[1.5px] border-dashed px-6 text-center transition-colors",
        dragging ? "border-primary bg-primary/[0.06]" : "border-foreground/20",
      ].join(" ")}
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
    >
      {busy ? (
        <>
          <Loader2 className="size-10 animate-spin text-primary" aria-hidden />
          <p className="mt-4 text-base font-medium">Opening…</p>
        </>
      ) : (
        <>
          <Files className="size-12 text-primary" strokeWidth={1.6} aria-hidden />
          <h1 className="mt-6 text-[28px] font-semibold tracking-tight">
            {dragging ? "Drop to open" : "Drop videos or a folder"}
          </h1>
          <p className="mt-2 text-[15px] text-muted-foreground">
            Save smaller copies on this Mac. Your originals stay untouched.
          </p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <Button size="lg" className="min-w-40 text-[15px]" onClick={pickVideos}>
              Choose videos…
            </Button>
            <Button size="lg" variant="secondary" className="min-w-40 text-[15px]" onClick={pickFolder}>
              Choose folder…
            </Button>
          </div>
        </>
      )}

      <div className="absolute inset-x-0 bottom-6 flex flex-col items-center gap-2 text-xs text-muted-foreground">
        {notice ? (
          <p role="alert" className="flex items-center gap-1.5 rounded-md bg-destructive/10 px-3 py-1.5 text-destructive">
            <XCircle className="size-3.5 shrink-0" aria-hidden />
            {notice}
          </p>
        ) : null}
        <p>MP4 · MOV · WebM · MKV · AVI</p>
        {footer}
      </div>
    </section>
  );
}
