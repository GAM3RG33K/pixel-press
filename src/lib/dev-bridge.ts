/**
 * Development / e2e bridge — stubs the Tauri IPC layer for browser development.
 *
 * Production is 100% native (Tauri shell). The browser build exists only for
 * UI development and Playwright e2e, and historically shipped a full WASM
 * FFmpeg + WebLLM fallback "for just in case". That fallback is gone; this
 * file is its honest minimal replacement: canned ffprobe/ffmpeg responses so
 * the whole UI (drop → probe → plan review → encode → result) works without
 * any native binaries.
 *
 * IMPORTANT: never imported in production bundles. `main.tsx` installs it only
 * when `import.meta.env.DEV` is true and no real Tauri internals are present.
 * The dynamic import keeps it out of the production graph entirely.
 */

export function installDevBridge(): void {
  if (typeof window === "undefined" || "__TAURI_INTERNALS__" in window) return;

  let callbackId = 0;
  const callbacks = new Map<number, (msg: unknown) => void>();
  const eventListeners = new Map<string, Set<(msg: unknown) => void>>();

  const hashString = (input: string): number => {
    let hash = 0;
    for (let i = 0; i < input.length; i += 1) {
      hash = (hash * 31 + input.charCodeAt(i)) | 0;
    }
    return Math.abs(hash);
  };

  // Paths mentioning AV1 probe as an already-efficient low-bitrate AV1 file, so
  // the "copy would be bigger" paths can be exercised in the browser.
  const isEfficientSource = (path: string) => /av1/i.test(path);

  const ffprobeJson = (seed: number, efficient = false): string =>
    JSON.stringify({
      streams: [
        {
          index: 0,
          codec_type: "video",
          codec_name: efficient ? "av1" : "h264",
          width: 1920,
          height: 800,
          avg_frame_rate: "24000/1001",
          r_frame_rate: "24000/1001",
          pix_fmt: "yuv420p",
          bit_rate: efficient ? "700000" : "1600000",
        },
        {
          index: 1,
          codec_type: "audio",
          codec_name: "aac",
          bit_rate: "128000",
          tags: { language: "eng" },
        },
        {
          index: 2,
          codec_type: "subtitle",
          codec_name: "subrip",
          tags: { language: "eng", title: "English" },
        },
        {
          index: 3,
          codec_type: "subtitle",
          codec_name: "ass",
          tags: { language: "hin", title: "Hindi" },
        },
      ],
      format: {
        format_name: "matroska,webm",
        duration: String(400 + (seed % 900)),
        bit_rate: efficient ? "828000" : "1600000",
        size: efficient ? String(Math.round((828_000 * (400 + (seed % 900))) / 8)) : "900000000",
      },
    });

  const fakeFolder = [
    "Happy Patel - Khattarnak Jasoos (2026) 720p 10bit DS4K NF WEBRip x265 HEVC_Hindi DDP 5.1 ESub - Infinitefy[Compress].mkv",
    "The.Interview.2014.1080p.10bit.BluRay.AV1.Opus.5.1-Retr0.mkv",
    "Coyote.vs.Acme.2026.1080p.HEVC.x265.RMTeam.mkv",
    "Me Time (2022) [720p] [WEBRip] [YTS.MX]/Me.Time.2022.720p.WEBRip.x264.AAC-[YTS.MX].mp4",
  ];

  // In-memory filesystem so the dev harness can "stage" files without a real disk.
  const files = new Map<string, Uint8Array>();
  let nextRid = 1;
  const handles = new Map<number, { path: string; offset: number }>();

  const toBytes = (value: unknown): Uint8Array => {
    if (value instanceof Uint8Array) return value;
    if (Array.isArray(value)) return Uint8Array.from(value as number[]);
    if (value && typeof value === "object" && "0" in value) {
      const arr = value as Record<string, number>;
      return Uint8Array.from(Object.values(arr));
    }
    return new Uint8Array();
  };

  const statOf = (path: string) => {
    const bytes = files.get(path);
    return {
      size: bytes?.byteLength ?? 0,
      mtime: { secs: 1_760_000_000, nanos: 0 },
      atime: { secs: 1_760_000_000, nanos: 0 },
      btime: { secs: 1_760_000_000, nanos: 0 },
      isFile: true,
      isDir: false,
      isSymlink: false,
      readonly: false,
      dev: 0,
      ino: 0,
      mode: 0o100644,
      nlink: 1,
      uid: 0,
      gid: 0,
      rdev: 0,
      blksize: 4096,
      blocks: 0,
    };
  };

  const handleInvoke = async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
    switch (cmd) {
      case "check_for_ffmpeg":
        return { ffmpeg_present: true, ffprobe_present: true, ffmpeg_version: "n6.1.1", ffprobe_version: "n6.1.1" };
      case "platform_info":
        return { os: "darwin", arch: "aarch64", tauri: "2" };
      case "get_app_config_dir":
        return "/tmp/pixel-press-dev";
      case "ffprobe_json":
        return ffprobeJson(hashString(String(args?.inputPath ?? "file")), isEfficientSource(String(args?.inputPath ?? "")));
      case "ffprobe_bytes":
        return ffprobeJson(hashString(String(args?.fileName ?? "file")));
      case "plugin:fs|create": {
        const path = String((args as { path?: string } | undefined)?.path ?? "/tmp/pixel-press-dev/staged");
        files.set(path, new Uint8Array());
        const rid = nextRid; nextRid += 1;
        handles.set(rid, { path, offset: 0 });
        return rid;
      }
      case "plugin:fs|open": {
        const path = String((args as { path?: string } | undefined)?.path ?? "/tmp/pixel-press-dev/staged");
        if (!files.has(path)) files.set(path, new Uint8Array());
        const rid = nextRid; nextRid += 1;
        handles.set(rid, { path, offset: 0 });
        return rid;
      }
      case "plugin:fs|write": {
        const rid = Number((args as { rid?: number } | undefined)?.rid ?? 0);
        const handle = handles.get(rid);
        const bytes = toBytes((args as { data?: unknown } | undefined)?.data);
        if (!handle) return 0;
        const existing = files.get(handle.path) ?? new Uint8Array();
        const merged = new Uint8Array(existing.byteLength + bytes.byteLength);
        merged.set(existing, 0);
        merged.set(bytes, existing.byteLength);
        files.set(handle.path, merged);
        handle.offset += bytes.byteLength;
        return bytes.byteLength;
      }
      case "plugin:fs|read_file": {
        const path = String((args as { path?: string } | undefined)?.path ?? "");
        return Array.from(files.get(path) ?? new Uint8Array());
      }
      case "plugin:fs|stat":
      case "plugin:fs|lstat":
        return statOf(String((args as { path?: string } | undefined)?.path ?? ""));
      case "plugin:fs|mkdir":
        return undefined;
      case "plugin:fs|remove": {
        const path = String((args as { path?: string } | undefined)?.path ?? "");
        files.delete(path);
        return undefined;
      }
      case "plugin:fs|rename": {
        const oldPath = String((args as { oldPath?: string } | undefined)?.oldPath ?? "");
        const newPath = String((args as { newPath?: string } | undefined)?.newPath ?? "");
        const bytes = files.get(oldPath);
        if (bytes) { files.delete(oldPath); files.set(newPath, bytes); }
        return undefined;
      }
      case "plugin:fs|copy_file": {
        const fromPath = String((args as { fromPath?: string } | undefined)?.fromPath ?? "");
        const toPath = String((args as { toPath?: string } | undefined)?.toPath ?? "");
        const bytes = files.get(fromPath);
        if (bytes) files.set(toPath, bytes.slice());
        return undefined;
      }
      case "plugin:resources|close": {
        const rid = Number((args as { rid?: number } | undefined)?.rid ?? 0);
        handles.delete(rid);
        return undefined;
      }
      case "generate_test_clip":
        return "/tmp/pixel-press-dev/test-clip.mp4";
      case "encode_paths":
        return { input_path: "/tmp/pixel-press-dev/in.mkv", output_path: "/tmp/pixel-press-dev/out.mp4" };
      case "encode_video": {
        const request = (args?.request ?? {}) as { request_id?: string; input_path?: string; max_output_bytes?: number };
        const requestId = request.request_id ?? "dev";
        const listeners = eventListeners.get("encode-progress");
        if (listeners) {
          for (const progress of [25, 50, 75, 100]) {
            for (const listener of listeners) {
              listener({ event: "encode-progress", id: requestId, payload: { requestId, progress } });
            }
          }
        }
        if (request.max_output_bytes && isEfficientSource(request.input_path ?? "")) {
          const limit = request.max_output_bytes;
          return {
            duration_ms: 400,
            exit_code: -1,
            size_bytes: 0,
            log_tail: [],
            exceeded_limit: true,
            observed_bytes: Math.round(limit * 0.3),
            projected_bytes: Math.round(limit * 1.44),
            stopped_at_progress: 20,
          };
        }
        return { duration_ms: 900, exit_code: 0, size_bytes: 180_000_000, log_tail: ["frame=2400 fps=30", "speed=1x"] };
      }
      case "ffmpeg_encoders":
        return [
          "Encoders:",
          " V....D libx264             encoder (producer: core)",
          " V....D libx265             encoder (producer: core)",
          " V....D libvpx-vp9          encoder (producer: core)",
          " A....D aac                 encoders (producer: core)",
        ].join("\n");
      case "cleanup_encode_dir":
        return true;
      case "next_available_path":
        return (args as { path?: string } | undefined)?.path ?? "/tmp/pixel-press-dev/out.mp4";
      case "reveal_path":
        return true;
      case "fs_read_dir":
        return fakeFolder.map((name, index) => ({
          path: `/stub/Movies/${name}`,
          kind: "file" as const,
          size: 900_000_000 + index * 400_000_000,
          last_modified: 1_760_000_000,
        }));
      case "pick_folder":
        return "/stub/Movies";
      case "pick_videos":
        // Tests can point the picker at another stub file (e.g. an AV1 one).
        return [window.localStorage.getItem("pp.dev.pickVideo") ?? "/stub/Movies/Sunset ridge.mp4"];
      case "allow_file_path":
        return true;
      case "read_file_text":
        return "";
      case "check_for_llm_at":
        return { ready: true, path: "/stub/models/smollm2-360m.gguf" };
      case "available_models":
        return [];
      case "cache_stats":
        return { total_bytes: 0, parts: [] };
      case "clear_cache":
        return 0;
      default:
        return null;
    }
  };

  const internals = {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { label: "main" },
    },
    invoke: handleInvoke,
    transformCallback: (callback: (msg: unknown) => void) => {
      callbackId += 1;
      callbacks.set(callbackId, callback);
      return callbackId;
    },
    unregisterCallback: (id: number) => {
      callbacks.delete(id);
    },
    convertFileSrc: (filePath: string) => filePath,
  } as Record<string, unknown>;

  // Capture the event channel so encode_video can emit progress like the real plugin.
  const baseInvoke = handleInvoke;
  internals.invoke = async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "plugin:event|listen") {
      const event = String(args?.event ?? "");
      const handler = Number(args?.handler ?? 0);
      const callback = callbacks.get(handler);
      if (callback) {
        const bucket = eventListeners.get(event) ?? new Set<(msg: unknown) => void>();
        bucket.add(callback);
        eventListeners.set(event, bucket);
      }
      return Math.floor(Math.random() * 1e9);
    }
    if (cmd === "plugin:event|unlisten") return undefined;
    return baseInvoke(cmd, args);
  };

  (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = internals;
  // Event-plugin unregistration for real listeners wired through plugin:event|listen/unlisten.
  (window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__: unknown }).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: () => undefined,
  };

  // Expose a deterministic list so dev sees a realistic Check-Up on open.
  (window as unknown as { __PIXEL_PRESS_DEV_BRIDGE__: boolean }).__PIXEL_PRESS_DEV_BRIDGE__ = true;
}
