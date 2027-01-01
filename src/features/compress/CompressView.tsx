import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  ArrowDownToLine,
  ChevronLeft,
  CircleCheck,
  FileVideo,
  FolderOpen,
  CheckCircle2,
  Clipboard,
  Loader2,
  Info,
  AlertTriangle,
  Zap,
} from "lucide-react";
import type { EncoderCapabilities, VideoMetadata } from "@/types/media";
import { Button } from "@/components/ui/button";
import { DropZone } from "@/components/DropZone";
import { StageCard } from "@/components/stage-card";
import { MediaPreview, type PreviewSource } from "@/features/compress/studio/MediaPreview";
import { Disclosure, InfoRow, Segmented, SettingRow } from "@/features/compress/studio/controls";
import { QUALITY_TIERS, applyQualityTier, type QualityTier } from "@/lib/quality-tier";
import { Marquee } from "@/components/marquee";
import { cn } from "@/lib/utils";
import {
  nativeStageInput,
  nativeProbeStaged,
  nativeCapabilities,
  nativeEncodeFile,
  isOutputLargerError,
  nativeOutPath,
  nativeOutCachePath,
  nativeProbePath,
  tryProbeSlice,
  type NativeStagedInput,
} from "@/lib/ffmpeg/native-engine";
import { isHugeFile } from "@/lib/ffmpeg/huge-file";
import { resolveFallbackCodec } from "@/lib/ffmpeg/encoder-inventory";
import {
  buildVideoSnippet,
  buildPosterPath,
} from "@/lib/snippet";
import {
  PRESETS,
  buildVariantPlan,
  buildWorkbenchVariants,
  type VariantSelection,
} from "@/lib/workflow";
import { resolveRecipe, type ResolvedRecipeResult } from "@/lib/ai/plan";
import { PlanReview } from "@/components/plan-review";
import { ModelRequiredModal } from "@/components/model-required-modal";
import { useUserPresets } from "@/lib/use-user-presets";
import { useLlmStatus } from "@/lib/use-llm-status";
import { IntentBar } from "@/components/intent-bar";
import type { EncodeRecipe, RecipeSources } from "@/lib/ffmpeg/recipe";
import { useAiMode } from "@/lib/ai/use-ai-mode";
import { registerTask, updateTask, completeTask, failTask, cancelTask } from "@/lib/tasks/registry";
import { fetchSampleClip } from "@/lib/sample";
import { diag, captureError } from "@/lib/diagnostics";
import { etaFromProgress, formatBytes, formatRemaining, formatSizeRange } from "@/lib/format";
import { logBeforeAfter } from "@/lib/compare-log";
import { CompressionStat } from "@/components/compression-stat";
import { expectedOutputBytes, growthReason, predictGrowth } from "@/lib/growth";

interface OutputFile {
  label: string;
  fileName: string;
  sizeBytes: number;
  durationMs: number;
  blob?: Blob;
  /** Native path for on-disk outputs (Tauri) — used for Reveal-in-Finder instead of Blob downloads. */
  path?: string;
  container: import("@/types/media").ContainerFormat;
}

export function CompressView({
  initialFile,
  onBack,
}: {
  /** Routed from the press home: drop 1 file → single flow, pre-loaded here. */
  initialFile?: { file: File; path?: string; sizeBytes?: number } | null;
  onBack?: () => void;
} = {}) {
  const [file, setFile] = useState<File | null>(null);
  const [metadata, setMetadata] = useState<VideoMetadata | null>(null);
  const [capabilities, setCapabilities] = useState<EncoderCapabilities | null>(null);
  const [intentText, setIntentText] = useState("");
  const [activePresetId, setActivePresetId] = useState<string | null>("hero-loop");
  const [status, setStatus] = useState<
    "idle" | "probing" | "ready" | "encoding" | "done" | "error"
  >("idle");
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const encodeStartedAtRef = useRef<number | null>(null);
  const [outputs, setOutputs] = useState<OutputFile[]>([]);
  /** Copies stopped and deleted because they were heading past the original's size. */
  const [discarded, setDiscarded] = useState<{ label: string; projectedBytes: number }[]>([]);
  const [copied, setCopied] = useState<"html" | "jsx" | null>(null);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [stageProgress, setStageProgress] = useState<import("@/components/stage-card").StageProgressState | null>(null);
  /** Post-encode "Try 3 quality levels" trial. */
  const [qualityTrials, setQualityTrials] = useState<{
    status: "idle" | "running" | "done" | "error";
    levels: { crf: number; bytes: number; fileName: string; blob?: Blob; path?: string }[];
    error?: string;
  }>({ status: "idle", levels: [] });
  /** Temp copy of the selected file, staged once per selection. */
  const stagedRef = useRef<NativeStagedInput | null>(null);
  /** Absolute source path when the file came from a native Tauri drop (never modified). */
  const sourcePathRef = useRef<string | null>(null);
  const sourceSizeRef = useRef<number | null>(null);

  /** Mirrors sourcePathRef for rendering (preview + save location). */
  const [sourcePath, setSourcePath] = useState<string | null>(null);
  const [qualityTier, setQualityTier] = useState<QualityTier>("balanced");
  /** Format row choice for automatic container ("mp4" or "both"); undefined = let the plan decide. */
  const [variantSelection, setVariantSelection] = useState<VariantSelection | undefined>(undefined);

  const currentPlan = useMemo(() => buildVariantPlan(intentText, metadata), [intentText, metadata]);
  const aiMode = useAiMode();
  const [recipeResult, setRecipeResult] = useState<ResolvedRecipeResult | null>(null);
  /** Hand-edits from the plan-review table and applied user presets — override the resolved recipe. */
  const [override, setOverride] = useState<{ recipe: EncodeRecipe; sources: RecipeSources } | null>(null);
  const { presets, advancedMode, setAdvancedMode, applyPreset, savePreset, deletePreset } = useUserPresets();
  const [showModelModal, setShowModelModal] = useState(false);
  const [runningIntent, setRunningIntent] = useState(false);
  const [aiNote, setAiNote] = useState<string | null>(null);
  const bestEffortRef = useRef(false);
  const llmStatus = useLlmStatus();

  useEffect(() => {
    if (!metadata) {
      setRecipeResult(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      resolveRecipe(metadata, intentText.trim() || undefined, aiMode).then((result) => {
        if (!cancelled) setRecipeResult(result);
      });
    }, 1200);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [metadata, intentText, aiMode]);

  // Editing the intent releases the applied preset/hand-edit override — re-parse drives the table again.
  const lastIntentRef = useRef(intentText);
  useEffect(() => {
    if (lastIntentRef.current !== intentText) {
      lastIntentRef.current = intentText;
      setOverride(null);
      bestEffortRef.current = false;
    }
  }, [intentText]);

  const resolvedRecipe: EncodeRecipe = override?.recipe ?? recipeResult?.recipe ?? {
    targetCodec: currentPlan.targetCodec,
    crf: currentPlan.crf,
    ...(currentPlan.twoPass !== undefined ? { twoPass: currentPlan.twoPass } : {}),
    ...(currentPlan.preserveKeyframes !== undefined ? { preserveKeyframes: currentPlan.preserveKeyframes } : {}),
    ...(currentPlan.targetScale ? { targetScale: currentPlan.targetScale } : {}),
    outputContainer: "auto",
    audioHandling: currentPlan.audioHandling === "strip" ? "strip" : currentPlan.audioHandling ?? "copy",
    subtitleHandling: { mode: "copy" as const },
    stripMetadata: false,
    faststart: true,
  };
  const resolvedSources: RecipeSources = override?.sources ?? recipeResult?.sources ?? {};
  const resolvedPlan = recipeResult?.plan ?? currentPlan;
  const resolvedPlanLabel = recipeResult?.used === 'ai' ? `AI plan: ${resolvedPlan.ruleSource}` : resolvedPlan.ruleSource;
  /** Explicit "Run intent" — the only path that spends an on-device LLM call. */
  const runIntent = useCallback(async () => {
    if (!metadata || !intentText.trim()) return;
    setRunningIntent(true);
    setAiNote(null);
    try {
      const resolved = await resolveRecipe(metadata, intentText.trim(), aiMode === 'rule-engine' ? 'smollm2-360m' : aiMode);
      setRecipeResult(resolved);
      setOverride({ recipe: resolved.recipe, sources: resolved.sources });
      setAiNote(
        resolved.used === "ai"
          ? `AI plan — ${resolved.plan.ruleSource}`
          : `Rule engine (AI unavailable${resolved.error ? `: ${resolved.error}` : ""})`,
      );
    } catch (error) {
      setAiNote(`Intent failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setRunningIntent(false);
    }
  }, [metadata, intentText, aiMode]);

  /** Ready-to-select chips derived from the AI's current answer — regular users only. */
  const intentChips = useMemo(() => {
    if (llmStatus.status !== "ready" || advancedMode) return [];
    const codecLabel =
      resolvedRecipe.targetCodec === "vp9" ? "VP9"
      : resolvedRecipe.targetCodec === "h265" ? "H.265"
      : resolvedRecipe.targetCodec === "av1" ? "AV1"
      : "H.264";
    const chips: { id: string; label: string; onClick: () => void }[] = [
      {
        id: "vp9",
        label: "Switch to WebM (VP9)",
        onClick: () => setOverride({ recipe: { ...resolvedRecipe, targetCodec: "vp9" }, sources: { ...resolvedSources, targetCodec: "you" } }),
      },
      {
        id: "h264",
        label: "Switch to MP4 (H.264)",
        onClick: () => setOverride({ recipe: { ...resolvedRecipe, targetCodec: "h264" }, sources: { ...resolvedSources, targetCodec: "you" } }),
      },
      {
        id: "audio-toggle",
        label: resolvedRecipe.audioHandling === "strip" ? "Restore audio" : "Strip audio",
        onClick: () =>
          setOverride({
            recipe: { ...resolvedRecipe, audioHandling: resolvedRecipe.audioHandling === "strip" ? "copy" : "strip" },
            sources: { ...resolvedSources, audioHandling: "you" },
          }),
      },
      {
        id: "1080p",
        label: "Cap at 1080p",
        onClick: () => setOverride({ recipe: { ...resolvedRecipe, targetScale: { width: 1920, height: 1080 } }, sources: { ...resolvedSources, targetScale: "you" } }),
      },
      {
        id: "crf-small",
        label: "Smaller file (CRF +4)",
        onClick: () => setOverride({ recipe: { ...resolvedRecipe, crf: Math.min(51, resolvedRecipe.crf + 4) }, sources: { ...resolvedSources, crf: "you" } }),
      },
      {
        id: "crf-quality",
        label: "Cleaner (CRF −4)",
        onClick: () => setOverride({ recipe: { ...resolvedRecipe, crf: Math.max(0, resolvedRecipe.crf - 4) }, sources: { ...resolvedSources, crf: "you" } }),
      },
    ];
    return chips.filter((chip) => !((chip.id === "vp9" && codecLabel === "VP9") || (chip.id === "h264" && codecLabel === "H.264")));
  }, [llmStatus.status, advancedMode, resolvedRecipe, resolvedSources]);

  const variantSet = useMemo(() => {
    if (!metadata) return null;
    const set = buildWorkbenchVariants(resolvedPlan, metadata.fileSize, metadata, "optimized", intentText, resolvedRecipe, variantSelection);
    return { ...set, variants: applyQualityTier(set.variants, qualityTier, metadata.fileSize) };
  }, [resolvedPlan, metadata, intentText, resolvedRecipe, qualityTier, variantSelection]);

  // Native builds get capabilities from the downloaded ffmpeg directly.
  useEffect(() => {
    if (metadata) {
      nativeCapabilities()
        .then(setCapabilities)
        .catch(() => undefined);
    }
  }, [metadata]);

  const loadSample = useCallback(async () => {
    setError(null);
    setStatus("probing");
    try {
      const sample = await fetchSampleClip();
      await analyzeFile(sample);
    } catch (caught) {
      const normalized = captureError(caught);
      diag.error('compress.sample', `sample fetch/analysis failed: ${normalized.message}`, {
        name: normalized.name,
        stack: normalized.stack,
      });
      setStageProgress(null);
      setError(normalized.message);
      setStatus("error");
    }
  }, []);

  const analyzeFile = useCallback(async (incoming: File, path?: string, sizeBytes?: number) => {
    abortRef.current?.abort();
    abortRef.current = new AbortController();
    setFile(incoming);
    sourcePathRef.current = null;
    setSourcePath(null);
    sourceSizeRef.current = null;
    setOutputs([]);
    setDiscarded([]);
    setError(null);
    setProgress(0);
    setStatus("probing");
    setMetadata(null);
    setCapabilities(null);

    try {
      let metadataResult;
      if (true) {
        if (stagedRef.current) {
          const oldDir = stagedRef.current.dir;
          void import("@tauri-apps/api/core").then((m) => m.invoke("cleanup_encode_dir", { path: oldDir }));
          stagedRef.current = null;
        }
        const effectiveSize = sizeBytes ?? incoming.size;
        if (path) {
          // Native drop: probe the real path directly — no copy, source untouched.
          sourcePathRef.current = path;
          setSourcePath(path);
          sourceSizeRef.current = effectiveSize;
          metadataResult = await nativeProbePath(path, incoming.name, effectiveSize);
          setStageProgress(null);
          setCapabilities(await nativeCapabilities().catch(() => null));
          setMetadata(metadataResult.metadata);
          setStatus("ready");
          return;
        }
        // Browser pick: huge files get a slice probe from the first 40 MB.
        let sliced: { metadata: VideoMetadata; raw: string } | null = null;
        if (isHugeFile(incoming)) {
          const slice = incoming.slice(0, 40 * 1024 * 1024);
          sliced = await tryProbeSlice(slice, incoming.name, incoming.size);
        }
        const stagingStarted = performance.now();
        setStageProgress({ copied: 0, total: incoming.size, startedAt: stagingStarted });
        const staged = await nativeStageInput(
          incoming,
          `${incoming.name.replace(/\.[^./]+$/, "") || "video"}-optimized.mp4`,
          (copied, total) => setStageProgress({ copied, total, startedAt: stagingStarted }),
        );
        stagedRef.current = staged;
        metadataResult = sliced ?? (await nativeProbeStaged(staged, incoming.name, incoming.size));
        setCapabilities(await nativeCapabilities().catch(() => null));
      }
      setMetadata(metadataResult.metadata);
      setStageProgress(null);
      setStatus("ready");
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === "AbortError") {
        diag.info('compress', 'probe aborted by user');
        return;
      }
      const normalized = captureError(caught);
      diag.error('compress', `probe failed: ${normalized.message}`, {
        name: normalized.name,
        stack: normalized.stack,
      });
      setError(normalized.message);
      setStatus("error");
    }
  }, []);

  // Route from the press home: pre-load the dropped file (re-arms per route).
  const lastHandledFileRef = useRef<typeof initialFile>(null);
  useEffect(() => {
    if (!initialFile || lastHandledFileRef.current === initialFile) return;
    lastHandledFileRef.current = initialFile;
    void analyzeFile(initialFile.file, initialFile.path, initialFile.sizeBytes);
  }, [initialFile, analyzeFile]);

  const CONTAINER_EXT: Record<string, string> = { mp4: "mp4", webm: "webm", mov: "mov", mkv: "mkv", avi: "avi" };

  const encodeNow = useCallback(async (modeOverride?: import("@/lib/settings").AIMode) => {
    if (!file || !metadata) return;

    // Resolve the recipe first — the needs-model gate lives here, before any encode starts.
    const resolved = override
      ? {
          recipe: override.recipe,
          sources: override.sources,
          used: "rule-engine" as const,
          plan: recipeResult?.plan ?? buildVariantPlan(intentText, metadata),
          needsModel: false,
          intentNotes: [] as string[],
        }
      : await resolveRecipe(metadata, intentText.trim() || undefined, modeOverride ?? aiMode);

    if (resolved.needsModel && !bestEffortRef.current) {
      setShowModelModal(true);
      return;
    }

    const recipe = resolved.recipe;
    const effectiveDuration =
      recipe.trimEnd !== undefined
        ? Math.max(0.1, recipe.trimEnd - (recipe.trimStart ?? 0))
        : metadata.duration;

    encodeStartedAtRef.current = Date.now();
    setStatus("encoding");
    setError(null);
    setProgress(0);
    setOutputs([]);
    setDiscarded([]);
    setFallbackNotice(null);

    abortRef.current?.abort();
    abortRef.current = new AbortController();
    const base = file.name.replace(/\.[^./]+$/, "") || "video";

    const subIndices =
      recipe.subtitleHandling.mode === "only"
        ? (metadata.subtitleStreams ?? [])
            .filter((s) =>
              recipe.subtitleHandling.mode === "only" &&
              recipe.subtitleHandling.languages.includes((s.lang ?? "").toLowerCase()),
            )
            .map((s) => s.index)
        : undefined;
    if (
      recipe.subtitleHandling.mode === "only" &&
      subIndices &&
      subIndices.length === 0 &&
      (metadata.subtitleStreams ?? []).length > 0
    ) {
      diag.warn('compress', 'keep-only subtitle request matched no streams — output will have no subtitles', {
        wanted: recipe.subtitleHandling.languages,
        available: (metadata.subtitleStreams ?? []).map((s) => s.lang ?? "und"),
      });
      setFallbackNotice(
        `Requested subtitle language(s) ${recipe.subtitleHandling.languages.join(", ")} not found in source — output will contain no subtitles.`,
      );
    }

    const variantsToEncode = applyQualityTier(
      buildWorkbenchVariants(resolved.plan, metadata.fileSize, metadata, "optimized", intentText, recipe, variantSelection).variants,
      qualityTier,
      metadata.fileSize,
    );
      let taskId: string | null = null;
    setDiscarded([]);
    const discardedNow: { label: string; projectedBytes: number }[] = [];
    const sourceLimit = sourceSizeRef.current || metadata.fileSize || file.size || 0;
    try {
      const encoded: OutputFile[] = [];

      for (const variant of variantsToEncode) {
        if (abortRef.current.signal.aborted) {
          if (taskId) cancelTask(taskId);
          setStatus("ready");
          return;
        }
        const outExt = CONTAINER_EXT[variant.container] ?? "mp4";
        const outName = `${base}-${outExt === "mp4" ? "h264" : outExt}.${outExt}`;
        const srcPath = sourcePathRef.current;
        const sourceDir = srcPath ? srcPath.replace(/[/\\][^/\\]+$/, "") : null;
        const sep = srcPath && srcPath.includes("\\") ? "\\" : "/";
        taskId = registerTask({
          workbench: "compress",
          label: `Compress · ${variant.label}`,
          stage: "Starting encode…",
          progress: 0,
          cancel: () => abortRef.current?.abort(),
        });
        const currentTaskId = taskId;

        let staged = stagedRef.current;
        if (!sourcePathRef.current && !staged) {
          staged = await nativeStageInput(file, outName);
          stagedRef.current = staged;
        }
        const inputPath = sourcePathRef.current ?? staged!.tmpPath;
        let outPath = staged ? nativeOutPath(staged, outName) : await nativeOutCachePath(outName);
        if (sourceDir) {
          const { invoke } = await import("@tauri-apps/api/core");
          outPath = await invoke<string>("next_available_path", { path: `${sourceDir}${sep}${outName}` });
        }
        // An ffmpeg build without libx265 falls back to H.264 (reported below).
        const encodeCodec = capabilities ? resolveFallbackCodec(variant.codec, capabilities).codec : variant.codec;
        let done: Awaited<ReturnType<typeof nativeEncodeFile>>;
        try {
          done = await nativeEncodeFile({
            inputPath,
            outputPath: outPath,
            codec: encodeCodec,
            crf: variant.crf,
            ...(variant.targetScale
              ? {
                  width: variant.targetScale.width,
                  height: variant.targetScale.height,
                }
              : {}),
            stripAudio: recipe.audioHandling === "strip",
            audioHandling: recipe.audioHandling,
            subtitleHandling: recipe.subtitleHandling,
            ...(subIndices !== undefined ? { subtitleStreamIndices: subIndices } : {}),
            stripMetadata: recipe.stripMetadata,
            ...(recipe.trimStart !== undefined ? { trimStart: recipe.trimStart } : {}),
            ...(recipe.trimEnd !== undefined ? { trimEnd: recipe.trimEnd } : {}),
            faststart: recipe.faststart && (variant.container === "mp4" || variant.container === "mov"),
            durationSeconds: effectiveDuration,
            onProgress: (p) => {
              setProgress(p);
              updateTask(currentTaskId, { progress: p, stage: `${variant.label} · encoding` });
            },
            // Never keep a copy that is bigger than the original.
            ...(sourceLimit > 0 ? { maxOutputBytes: sourceLimit } : {}),
            signal: abortRef.current.signal,
          });
        } catch (encodeError) {
          if (!isOutputLargerError(encodeError)) throw encodeError;
          diag.info("compress", `copy would be larger than the original — discarded: ${variant.label}`, {
            sourceBytes: sourceLimit,
            projectedBytes: encodeError.projectedBytes,
            stoppedAtProgress: encodeError.stoppedAtProgress,
          });
          discardedNow.push({ label: variant.label, projectedBytes: encodeError.projectedBytes });
          completeTask(currentTaskId);
          setProgress(0);
          continue;
        }
        const encodedResult = {
          data: undefined as undefined,
          outputFileName: outName,
          durationMs: done.durationMs,
          sizeBytes: done.sizeBytes,
          log: done.log,
          path: outPath,
        };

        if (encodeCodec !== variant.requestedCodec) {
          setFallbackNotice(
            `Requested ${variant.requestedCodec.toUpperCase()}, which this build's encoder does not provide — encoded as ${encodeCodec.toUpperCase()} instead.`,
          );
        }

        logBeforeAfter({
          label: variant.label,
          inputFileName: file.name,
          inputBytes: sourceSizeRef.current ?? file.size,
          outputBytes: encodedResult.sizeBytes ?? 0,
          codec: encodeCodec,
          requestedCodec: variant.requestedCodec,
          crf: variant.crf,
          container: variant.container,
          encodeMs: encodedResult.durationMs,
          metadata,
          outputScale: variant.targetScale,
          audioHandling: recipe.audioHandling,
          subtitleHandling: recipe.subtitleHandling,
          stripMetadata: recipe.stripMetadata,
        });
        encoded.push({
          label: variant.label,
          fileName: encodedResult.outputFileName,
          sizeBytes: encodedResult.sizeBytes ?? 0,
          durationMs: encodedResult.durationMs,
          ...(encodedResult.path ? { path: encodedResult.path } : {}),
          container: variant.container,
        });
        completeTask(currentTaskId);
        setProgress(0);
        // Let the webview preview the new copy (single-file scope grant).
        void import("@tauri-apps/api/core")
          .then((m) => m.invoke("allow_file_path", { path: outPath }))
          .catch(() => undefined);

        diag.info('compress', `variant encoded: ${variant.label}`, {
          bytes: encodedResult.sizeBytes,
          durationMs: encodedResult.durationMs,
          crf: variant.crf,
          codec: variant.codec,
        });
      }

      diag.info('compare', 'compress run summary', {
        outputs: encoded.map((o) => ({ label: o.label, bytes: o.sizeBytes, container: o.container })),
        totalInputBytes: metadata.fileSize * encoded.length,
        totalOutputBytes: encoded.reduce((sum, o) => sum + o.sizeBytes, 0),
        savedBytes: metadata.fileSize * encoded.length - encoded.reduce((sum, o) => sum + o.sizeBytes, 0),
        outputCount: encoded.length,
        codec: recipe.targetCodec,
        crf: recipe.crf,
      });
      setOutputs(encoded);
      setDiscarded(discardedNow);
      setStatus("done");
    } catch (caught) {
      const aborted =
        (caught instanceof DOMException && caught.name === "AbortError") ||
        (caught instanceof Error && /abort/i.test(caught.message));
      if (aborted) {
        diag.info('compress', 'encode aborted by user');
        if (taskId) cancelTask(taskId);
        setStatus("ready");
        return;
      }
      const normalized = captureError(caught);
      diag.error('compress', `encode failed: ${normalized.message}`, {
        name: normalized.name,
        stack: normalized.stack,
      });
      if (taskId) failTask(taskId, normalized.message);
      setError(normalized.message);
      setStatus("error");
    }
  }, [file, metadata, aiMode, override, recipeResult, intentText, qualityTier, variantSelection, capabilities]);

  const download = useCallback((output: OutputFile) => {
    // Native: the encoded file is already on disk — reveal it instead of copying into memory.
    if (output.path) {
      void import("@tauri-apps/api/core").then((m) => m.invoke("reveal_path", { path: output.path })).catch(() => undefined);
      return;
    }
    if (!output.blob) {
      diag.warn("compress", "download requested but no blob/path available", { fileName: output.fileName });
      return;
    }
    const url = URL.createObjectURL(output.blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = output.fileName;
    anchor.click();
    URL.revokeObjectURL(url);
  }, []);

  const copySnippet = useCallback(
    async (kind: "html" | "jsx") => {
      if (outputs.length === 0) return;
      const snippetOutputs = outputs.filter((output) => (output.container === "mp4" || output.container === "mov" || output.container === "webm"));
      const snippet = buildVideoSnippet(
        (snippetOutputs.length > 0 ? snippetOutputs : outputs).map((output) => ({
          fileName: output.fileName,
          path: `./${output.fileName}`,
          container: output.container,
          sizeBytes: output.sizeBytes,
        })),
        {
          posterFileName: `${(file?.name ?? "video").replace(/\.[^./]+$/, "")}-poster.webp`,
          posterPath: buildPosterPath(
            (file?.name ?? "video").replace(/\.[^./]+$/, ""),
          ),
          autoplay: resolvedRecipe.audioHandling === "strip",
          loop: true,
          preload: "metadata",
          withJsx: kind === "jsx",
        },
      );
      await navigator.clipboard.writeText(snippet);
      setCopied(kind);
      window.setTimeout(() => setCopied(null), 1800);
    },
    [outputs, resolvedRecipe, file],
  );

  const removeAudioPlanned = resolvedRecipe.audioHandling === "strip";

  const tryQualityLevels = useCallback(async () => {
    if (!file || !metadata) return;
    const base = resolvedRecipe.crf;
    const crfs = Array.from(new Set([Math.max(18, base - 6), base, Math.min(36, base + 6)]));
    setQualityTrials({ status: "running", levels: [] });
    const baseName = file.name.replace(/\.[^./]+$/, "") || "video";
    const levels: { crf: number; bytes: number; fileName: string; blob?: Blob; path?: string }[] = [];
    try {
      for (const crf of crfs) {
        if (abortRef.current?.signal.aborted) break;
        const outName = `${baseName}-q${crf}.mp4`;
        const codec = resolvedRecipe.targetCodec === "h265" ? "h265" : "h264";
        {
          const staged = stagedRef.current;
          const inputPath = sourcePathRef.current ?? staged?.tmpPath;
          if (!inputPath) throw new Error("Source is no longer staged — re-drop the file.");
          const srcPath = sourcePathRef.current;
          const srcDir = srcPath ? srcPath.replace(/[/\\][^/\\]+$/, "") : null;
          const sep = srcPath && srcPath.includes("\\") ? "\\" : "/";
          let outPath = staged ? nativeOutPath(staged, outName) : await nativeOutCachePath(outName);
          if (srcDir) {
            const { invoke } = await import("@tauri-apps/api/core");
            outPath = await invoke<string>("next_available_path", { path: `${srcDir}${sep}${outName}` });
          }
          const done = await nativeEncodeFile({
            inputPath,
            outputPath: outPath,
            codec,
            crf,
            stripAudio: resolvedRecipe.audioHandling === "strip",
            faststart: true,
            durationSeconds: metadata.duration,
            onProgress: () => undefined,
            ...(abortRef.current?.signal ? { signal: abortRef.current.signal } : {}),
          });
          levels.push({ crf, bytes: done.sizeBytes, fileName: outName, path: outPath });
        }
      }
      setQualityTrials({ status: "done", levels });
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      diag.error("compress.quality", `quality trials failed: ${message}`);
      setQualityTrials((prev) => ({ ...prev, status: "error", error: message }));
    }
  }, [file, metadata, resolvedRecipe]);


  // ── Studio view model ────────────────────────────────────────────────────
  const sourceBytes = sourceSizeRef.current || metadata?.fileSize || file?.size || 0;
  const busy = status === "encoding" || status === "probing";

  const [originalUrl, setOriginalUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) {
      setOriginalUrl(null);
      return;
    }
    if (sourcePath) {
      setOriginalUrl(convertFileSrc(sourcePath));
      return;
    }
    if (file.size > 0) {
      const url = URL.createObjectURL(file);
      setOriginalUrl(url);
      return () => URL.revokeObjectURL(url);
    }
    setOriginalUrl(null);
  }, [file, sourcePath]);

  const originalPreview: PreviewSource | null = originalUrl ? { src: originalUrl, label: "Original" } : null;
  const previewOutput = outputs.find((o) => o.path && (o.container === "mp4" || o.container === "mov" || o.container === "webm"));
  const compressedPreview: PreviewSource | null =
    status === "done" && previewOutput?.path ? { src: convertFileSrc(previewOutput.path), label: "Compressed" } : null;

  const variants = variantSet?.variants ?? [];
  const estimateBytes = variants[0]?.estimatedSizeBytes ?? 0;
  const growth = metadata && variants[0]
    ? predictGrowth(metadata, variants[0].codec, variants[0].crf, variants[0].targetScale)
    : null;
  const grownEstimate = growth?.likely && metadata
    ? expectedOutputBytes(growth, metadata.duration, resolvedRecipe.audioHandling === "strip" ? 0 : metadata.audioBitrate ?? 0)
    : 0;
  const shownEstimate = grownEstimate || estimateBytes;

  type FormatId = "both" | "mp4-h264" | "webm-vp9" | "mp4-h265";
  const formatValue: FormatId =
    variants.length > 1 ? "both"
    : variants[0]?.container === "webm" ? "webm-vp9"
    : variants[0]?.codec === "h265" ? "mp4-h265"
    : "mp4-h264";
  const formatOptions: { id: FormatId; label: string }[] = [
    { id: "mp4-h264", label: "MP4 · H.264" },
    { id: "webm-vp9", label: "WebM · VP9" },
    { id: "both", label: "MP4 + WebM" },
    ...(capabilities?.libx265 || formatValue === "mp4-h265" ? [{ id: "mp4-h265" as const, label: "MP4 · H.265" }] : []),
  ];
  const setFormat = (next: FormatId) => {
    setVariantSelection(next === "both" ? "both" : next === "mp4-h264" ? "mp4" : undefined);
    const patch: Partial<EncodeRecipe> =
      next === "webm-vp9" ? { outputContainer: "webm", targetCodec: "vp9" }
      : next === "mp4-h265" ? { outputContainer: "mp4", targetCodec: "h265" }
      : { outputContainer: "auto", targetCodec: "h264" };
    setOverride({
      recipe: { ...resolvedRecipe, ...patch },
      sources: { ...resolvedSources, outputContainer: "you", targetCodec: "you" },
    });
  };

  const shortSide = metadata ? Math.min(metadata.width, metadata.height) : 0;
  const portrait = metadata ? metadata.height > metadata.width : false;
  const scale = resolvedRecipe.targetScale;
  const currentShort = scale
    ? (scale.width && scale.height ? Math.min(scale.width, scale.height) : (scale.height ?? scale.width ?? shortSide))
    : shortSide;
  const sizeValue = !scale || currentShort >= shortSide ? "original" : String(currentShort);
  const sizeOptions = [
    { id: "original", label: metadata ? `Original · ${shortSide}p` : "Original" },
    ...[1080, 720, 480].filter((h) => h < shortSide).map((h) => ({ id: String(h), label: `${h}p` })),
  ];
  const setSize = (next: string) => {
    const { targetScale: _drop, ...rest } = resolvedRecipe;
    const h = Number(next);
    setOverride({
      recipe: next === "original" ? rest : { ...rest, targetScale: portrait ? { width: h } : { height: h } },
      sources: { ...resolvedSources, targetScale: "you" },
    });
  };

  const audioValue = resolvedRecipe.audioHandling === "strip" ? "remove" : "keep";
  const setAudio = (next: "keep" | "remove") =>
    setOverride({
      recipe: { ...resolvedRecipe, audioHandling: next === "remove" ? "strip" : "copy" },
      sources: { ...resolvedSources, audioHandling: "you" },
    });

  const clearSelection = () => {
    abortRef.current?.abort();
    if (stagedRef.current) {
      const dir = stagedRef.current.dir;
      void import("@tauri-apps/api/core").then((m) => m.invoke("cleanup_encode_dir", { path: dir }));
      stagedRef.current = null;
    }
    sourcePathRef.current = null;
    setSourcePath(null);
    sourceSizeRef.current = null;
    setFile(null);
    setMetadata(null);
    setOutputs([]);
    setDiscarded([]);
    setError(null);
    setFallbackNotice(null);
    setQualityTier("balanced");
    setVariantSelection(undefined);
    setStatus("idle");
  };

  const fmtDuration = (seconds: number) => {
    const s = Math.max(0, Math.round(seconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = String(s % 60).padStart(2, "0");
    return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
  };

  if (!file) {
    return (
      <section aria-labelledby="compress-view" className="flex h-full flex-col items-center justify-center gap-4 p-6">
        <h2 id="compress-view" className="text-lg font-semibold tracking-tight">Compress a video</h2>
        <div className="w-full max-w-xl">
          <DropZone onFile={analyzeFile} />
        </div>
        {status === "error" && error ? (
          <p className="text-sm text-destructive" role="alert">{error}</p>
        ) : null}
        {import.meta.env.DEV ? (
          <button type="button" onClick={loadSample} className="text-xs text-muted-foreground underline decoration-dotted underline-offset-4 hover:text-foreground">
            Load a sample clip (dev)
          </button>
        ) : null}
        {onBack ? (
          <Button variant="ghost" size="sm" onClick={onBack}>
            <ChevronLeft className="size-4" aria-hidden />
            Back
          </Button>
        ) : null}
      </section>
    );
  }

  // Headline describes the primary (first) copy; every copy is listed below it.
  const primaryBytes = outputs[0]?.sizeBytes ?? 0;
  const savedBytes = Math.max(0, sourceBytes - primaryBytes);
  const savedPct = sourceBytes > 0 ? Math.round((savedBytes / sourceBytes) * 100) : 0;
  const grew = outputs.length > 0 && primaryBytes > sourceBytes;

  return (
    <section aria-labelledby="compress-view" className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[minmax(0,1fr)_380px]">
      {/* ── Stage: the media ─────────────────────────────────────────────── */}
      <div className="flex min-h-0 min-w-0 flex-col gap-4 bg-stage p-6">
        <div className="flex min-w-0 items-center gap-2">
          {onBack ? (
            <button
              type="button"
              onClick={onBack}
              aria-label="Back to home"
              title="Back"
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <ChevronLeft className="size-5" aria-hidden />
            </button>
          ) : null}
          <h2 id="compress-view" className="min-w-0 flex-1 text-lg font-semibold tracking-tight">
            <Marquee title={file.name}>{file.name}</Marquee>
          </h2>
          {metadata ? (
            <p className="shrink-0 text-[13px] tabular-nums text-muted-foreground" data-selectable>
              {metadata.width} × {metadata.height}
              {metadata.fps > 0 ? ` · ${Math.round(metadata.fps)} fps` : ""}
              {metadata.duration > 0 ? ` · ${fmtDuration(metadata.duration)}` : ""}
            </p>
          ) : null}
        </div>

        {status === "probing" ? (
          <div className="flex min-h-0 flex-1 items-center justify-center rounded-xl bg-black/30 ring-1 ring-border/60">
            <div className="w-full max-w-md">
              <StageCard file={file} stageProgress={stageProgress} />
            </div>
          </div>
        ) : (
          <MediaPreview
            original={originalPreview}
            compressed={compressedPreview}
            {...(status === "error" && !metadata ? { caption: "This file couldn’t be read." } : {})}
          />
        )}
      </div>

      {/* ── Inspector ────────────────────────────────────────────────────── */}
      <aside aria-label="Compression settings" className="flex min-h-0 flex-col border-l border-border/70 bg-inspector">
        {status === "done" && outputs.length === 0 && discarded.length > 0 ? (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-4 pt-6">
              <p className="flex items-center gap-2 text-lg font-semibold tracking-tight">
                <AlertTriangle className="size-5 text-warning" aria-hidden />
                Kept your original
              </p>
              <p className="mt-5 text-[34px] font-semibold leading-none tracking-tight">No smaller copy</p>
              <p className="mt-3 text-[13px] text-muted-foreground" data-selectable>
                The copy was heading for about {formatBytes(Math.max(...discarded.map((d) => d.projectedBytes)))}, bigger than the
                original’s {formatBytes(sourceBytes)}, so it was stopped and deleted. Nothing was saved and your original is unchanged.
              </p>
              <p className="mt-3 text-[13px] text-muted-foreground">
                {growth?.newerSourceCodec
                  ? `This video is already compressed with ${growth.newerSourceCodec}, which packs more into each byte than ${resolvedRecipe.targetCodec === "h265" ? "H.265" : resolvedRecipe.targetCodec === "vp9" ? "VP9" : "H.264"}. `
                  : "This video is already compressed efficiently. "}
                A lower quality setting or a smaller frame size may still shrink it.
              </p>
            </div>
            <div className="flex flex-col gap-2 border-t border-border/70 p-6">
              {qualityTier !== "smaller" ? (
                <Button size="lg" className="w-full text-[15px]" onClick={() => { setQualityTier("smaller"); setDiscarded([]); setStatus("ready"); }}>
                  Try Smaller quality
                </Button>
              ) : null}
              <div className="grid grid-cols-2 gap-2">
                <Button variant="secondary" onClick={() => { setDiscarded([]); setStatus("ready"); }}>
                  Adjust settings
                </Button>
                <Button variant="secondary" onClick={() => { clearSelection(); onBack?.(); }}>
                  Another video
                </Button>
              </div>
            </div>
          </>
        ) : status === "done" && outputs.length > 0 ? (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-4 pt-6">
              <p className="flex items-center gap-2 text-lg font-semibold tracking-tight">
                <CircleCheck className="size-5 text-success" aria-hidden />
                {outputs.length === 1 ? "Copy saved" : `${outputs.length} copies saved`}
              </p>

              <p className="mt-5 text-[34px] font-semibold leading-none tracking-tight tabular-nums">
                {grew ? "No savings" : `${formatBytes(savedBytes)} saved`}
              </p>
              <p className="mt-2 text-[13px] tabular-nums text-muted-foreground" data-selectable>
                {formatBytes(sourceBytes)} → {formatBytes(primaryBytes)}
                {grew ? " · larger than the original" : ` · ${savedPct}% smaller`}
              </p>

              <ul className="mt-6 flex flex-col gap-1 border-t border-border/70 pt-4">
                {outputs.map((output) => (
                  <li key={output.fileName} className="flex items-center gap-3 rounded-lg py-2">
                    <FileVideo className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <Marquee title={output.fileName} className="text-[13px] font-medium">{output.fileName}</Marquee>
                      <p className="text-xs tabular-nums text-muted-foreground">
                        {output.container.toUpperCase()} · {formatBytes(output.sizeBytes)} · {Math.max(1, Math.round(output.durationMs / 1000))}s to encode
                      </p>
                    </div>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-8"
                      aria-label={output.path ? `Show ${output.fileName} in Finder` : `Download ${output.fileName}`}
                      title={output.path ? "Show in Finder" : "Download"}
                      onClick={() => download(output)}
                    >
                      {output.path ? <FolderOpen className="size-4" aria-hidden /> : <ArrowDownToLine className="size-4" aria-hidden />}
                    </Button>
                  </li>
                ))}
              </ul>

              <p className="mt-3 text-[13px] text-muted-foreground">
                {sourcePath ? "Saved next to the original. " : ""}Your original is unchanged.
              </p>
              {fallbackNotice ? (
                <p className="mt-3 rounded-md bg-warning/10 px-3 py-2 text-xs text-warning" role="status">{fallbackNotice}</p>
              ) : null}
              {discarded.length > 0 ? (
                <p className="mt-3 rounded-md bg-warning/10 px-3 py-2 text-xs text-warning" role="status">
                  Skipped {discarded.map((d) => d.label).join(", ")}: that copy would have been bigger than the original, so it was deleted.
                </p>
              ) : null}

              <div className="mt-6 border-t border-border/70 pt-2">
                <Disclosure title="More">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-muted-foreground">Copy &lt;video&gt; markup</span>
                    <Button size="sm" variant="secondary" onClick={() => copySnippet("html")}>
                      {copied === "html" ? <CheckCircle2 className="size-4 text-success" aria-hidden /> : <Clipboard className="size-4" aria-hidden />}
                      HTML
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => copySnippet("jsx")}>
                      {copied === "jsx" ? <CheckCircle2 className="size-4 text-success" aria-hidden /> : <Clipboard className="size-4" aria-hidden />}
                      JSX
                    </Button>
                  </div>

                  <div>
                    <p className="text-xs text-muted-foreground">
                      Encode three quality levels around this plan to compare sizes.
                    </p>
                    <Button
                      size="sm"
                      variant="secondary"
                      className="mt-2"
                      onClick={() => void tryQualityLevels()}
                      disabled={qualityTrials.status === "running"}
                    >
                      {qualityTrials.status === "running" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Zap className="size-4" aria-hidden />}
                      {qualityTrials.status === "running" ? "Encoding 3 levels…" : "Try 3 quality levels"}
                    </Button>
                    {qualityTrials.status === "error" ? (
                      <p className="mt-2 text-xs text-destructive" role="alert">{qualityTrials.error}</p>
                    ) : null}
                    {qualityTrials.levels.length > 0 ? (
                      <div className="mt-3 flex flex-col gap-2">
                        {qualityTrials.levels.map((level, index) => {
                          const inputBytes = metadata?.fileSize ?? level.bytes;
                          const pct = inputBytes > 0 ? Math.max(0, Math.round((1 - level.bytes / inputBytes) * 100)) : 0;
                          const isMiddle = index === Math.floor(qualityTrials.levels.length / 2);
                          const codecLabel = resolvedRecipe.targetCodec === "h265" ? "H.265" : "H.264";
                          return (
                            <CompressionStat
                              key={level.crf}
                              variant="row"
                              tag={`CRF ${level.crf}`}
                              savedPct={pct}
                              inputBytes={inputBytes}
                              outputBytes={level.bytes}
                              chips={[`${codecLabel} · CRF ${level.crf}`]}
                              {...(isMiddle ? { recommended: true } : {})}
                              action={
                                <Button size="sm" variant="ghost" aria-label={`Show CRF ${level.crf} in Finder`} onClick={() => download({ label: `CRF ${level.crf}`, fileName: level.fileName, sizeBytes: level.bytes, durationMs: 0, container: "mp4", ...(level.blob ? { blob: level.blob } : {}), ...(level.path ? { path: level.path } : {}) })}>
                                  {level.path ? <FolderOpen className="size-4" aria-hidden /> : <ArrowDownToLine className="size-4" aria-hidden />}
                                </Button>
                              }
                            />
                          );
                        })}
                        <p className="flex items-start gap-1.5 text-[11px] leading-snug text-muted-foreground">
                          <Info className="mt-0.5 size-3.5 shrink-0 text-info" aria-hidden />
                          <span>{recommendationNote(qualityTrials.levels, metadata?.fileSize ?? 0)}</span>
                        </p>
                      </div>
                    ) : null}
                  </div>

                  <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 font-mono text-[11px] text-muted-foreground" data-selectable>
                    <dt>plan</dt><dd className="text-foreground/80">{resolvedPlanLabel}</dd>
                    <dt>codec</dt><dd className="text-foreground/80">{resolvedRecipe.targetCodec} · CRF {outputs.length === 1 ? variants[0]?.crf ?? resolvedRecipe.crf : resolvedRecipe.crf} · {QUALITY_TIERS.find((t) => t.id === qualityTier)?.label}</dd>
                    <dt>audio</dt><dd className="text-foreground/80">{removeAudioPlanned ? "removed" : resolvedRecipe.audioHandling}</dd>
                    {metadata ? (<><dt>source</dt><dd className="text-foreground/80">{metadata.width}×{metadata.height} · {metadata.duration.toFixed(2)}s · {metadata.videoCodec}</dd></>) : null}
                  </dl>
                </Disclosure>
              </div>
            </div>

            <div className="flex flex-col gap-2 border-t border-border/70 p-6">
              {outputs[0] ? (
                <Button size="lg" className="w-full text-[15px]" onClick={() => download(outputs[0]!)}>
                  {outputs[0].path ? "Show in Finder" : "Download"}
                </Button>
              ) : null}
              <div className="grid grid-cols-2 gap-2">
                <Button variant="secondary" onClick={() => { setOutputs([]); setStatus("ready"); }}>
                  Adjust settings
                </Button>
                <Button variant="secondary" onClick={() => { clearSelection(); onBack?.(); }}>
                  Another video
                </Button>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-4 pt-6">
              <h3 className="text-lg font-semibold tracking-tight">Compression</h3>

              <fieldset disabled={busy || !metadata} className="mt-4 flex flex-col disabled:opacity-60">
                <legend className="sr-only">Quality</legend>
                <Segmented
                  label="Quality"
                  value={qualityTier}
                  options={QUALITY_TIERS}
                  onChange={setQualityTier}
                />

                <div className="mt-6">
                  <p className="text-[13px] text-muted-foreground">Estimated size</p>
                  <p
                    className={cn("mt-1 text-[34px] font-semibold leading-none tracking-tight tabular-nums", grownEstimate > 0 && "text-warning")}
                    aria-live="polite"
                  >
                    {metadata && shownEstimate > 0
                      ? formatSizeRange(shownEstimate * 0.8, shownEstimate * 1.2)
                      : "—"}
                  </p>
                  <p className="mt-2 text-[13px] text-muted-foreground tabular-nums">
                    Original {formatBytes(sourceBytes)}
                    {variants.length > 1 ? ` · plus a WebM copy (~${formatBytes(variants[1]!.estimatedSizeBytes)})` : ""}
                  </p>
                  {growth?.likely ? (
                    <p className="mt-3 flex items-start gap-2 rounded-md bg-warning/10 px-3 py-2 text-xs text-warning" role="status">
                      <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden />
                      <span>
                        {growthReason(growth)} Try Smaller quality or a smaller size. If the copy comes out bigger anyway, it is stopped and deleted.
                      </span>
                    </p>
                  ) : null}
                </div>

                <div className="mt-5 border-t border-border/70 pt-2">
                  <SettingRow label="Format" value={formatValue} options={formatOptions} onChange={setFormat} />
                  <SettingRow label="Size" value={sizeValue} options={sizeOptions} onChange={setSize} />
                  <SettingRow
                    label="Audio"
                    value={audioValue}
                    options={[{ id: "keep", label: "Keep sound" }, { id: "remove", label: "Remove sound" }]}
                    onChange={setAudio}
                    {...(metadata && !metadata.hasAudio ? { note: "No audio track" } : {})}
                  />
                  <InfoRow label="Save to">{sourcePath ? "Next to the original" : "App folder"}</InfoRow>
                </div>
              </fieldset>

              {metadata ? (
                <div className="mt-3 border-t border-border/70 pt-2">
                  <Disclosure title="Advanced settings">
                    <IntentBar
                      status={llmStatus.status}
                      value={intentText}
                      onChange={setIntentText}
                      presets={PRESETS}
                      activePresetId={activePresetId}
                      onPresetClick={(preset) => {
                        setActivePresetId(preset.id);
                        setIntentText(preset.intent);
                      }}
                      onRunIntent={() => void runIntent()}
                      running={runningIntent}
                      aiNote={aiNote}
                      chips={intentChips}
                      {...(removeAudioPlanned ? { hint: "Audio will be removed from the copy." } : {})}
                    />
                    <PlanReview
                      recipe={resolvedRecipe}
                      sources={resolvedSources}
                      advancedMode={advancedMode}
                      onAdvancedModeChange={setAdvancedMode}
                      onRecipeChange={(next, changed) => {
                        if (changed === "crf") setQualityTier("balanced");
                        setOverride({
                          recipe: next,
                          sources: { ...resolvedSources, [changed]: "you" },
                        });
                      }}
                      userPresets={presets}
                      onApplyPreset={(preset) => {
                        const applied = applyPreset(preset);
                        setOverride({ recipe: applied.recipe, sources: applied.sources });
                      }}
                      onDeletePreset={deletePreset}
                      onSavePreset={(name) => {
                        void savePreset(name, resolvedRecipe);
                      }}
                      metadata={metadata}
                      intentNotes={override ? [] : (recipeResult?.intentNotes ?? [])}
                    />
                    {capabilities ? (
                      <p className="text-[11px] text-muted-foreground">
                        Encoders: H.264 {capabilities.libx264 ? "✓" : "—"} · H.265 {capabilities.libx265 ? "✓" : "—"} · VP9 {capabilities.libvpxVp9 ? "✓" : "—"}
                      </p>
                    ) : null}
                  </Disclosure>
                </div>
              ) : null}
            </div>

            <div className="flex flex-col gap-3 border-t border-border/70 p-6">
              {error ? (
                <p className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert">{error}</p>
              ) : null}
              {fallbackNotice ? (
                <p className="rounded-md bg-warning/10 px-3 py-2 text-xs text-warning" role="status">{fallbackNotice}</p>
              ) : null}

              {status === "encoding" ? (
                <>
                  <div>
                    <div className="flex items-center justify-between text-xs tabular-nums text-muted-foreground">
                      <span>Compressing…</span>
                      <span>
                        {formatRemaining(etaFromProgress(encodeStartedAtRef.current ?? undefined, progress))} · {Math.round(progress)}%
                      </span>
                    </div>
                    <div
                      className="mt-2 h-1.5 overflow-hidden rounded-full bg-secondary"
                      role="progressbar"
                      aria-label="Compression progress"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(progress)}
                    >
                      <div className="h-full rounded-full bg-primary transition-[width] duration-150" style={{ width: `${Math.min(100, Math.max(0, progress))}%` }} />
                    </div>
                  </div>
                  <Button variant="secondary" className="w-full" onClick={() => abortRef.current?.abort()}>
                    Cancel
                  </Button>
                </>
              ) : (
                <Button
                  size="lg"
                  className="w-full text-[15px]"
                  onClick={() => void encodeNow()}
                  disabled={!metadata || status === "probing"}
                >
                  {variants.length > 1 ? `Compress ${variants.length} copies` : "Compress copy"}
                </Button>
              )}
            </div>
          </>
        )}
      </aside>

      {showModelModal ? (
        <ModelRequiredModal
          intent={intentText}
          onModelReady={() => {
            setShowModelModal(false);
            bestEffortRef.current = false;
            void encodeNow("smollm2-360m");
          }}
          onBestEffort={() => {
            setShowModelModal(false);
            bestEffortRef.current = true;
            void encodeNow();
          }}
          onCancel={() => setShowModelModal(false)}
        />
      ) : null}
    </section>
  );
}


function recommendationNote(levels: { crf: number; bytes: number }[], sourceBytes: number): string {
  if (levels.length === 0) return "";
  const middle = Math.floor(levels.length / 2);
  const rec = levels[middle];
  if (!rec) return "";
  const lower = levels[0];
  const higher = levels[levels.length - 1];
  const savedVsSource = sourceBytes > 0 ? Math.max(0, Math.round((1 - rec.bytes / sourceBytes) * 100)) : null;
  const sizeWord = savedVsSource !== null ? `, ${savedVsSource}% smaller than the source` : "";
  return `Recommended: CRF ${rec.crf} — the middle of your three-level ladder (CRF ${lower?.crf} / ${rec.crf} / ${higher?.crf}). It is the best size-per-quality trade of the three: visibly tighter than CRF ${lower?.crf}${sizeWord}, and cleaner than CRF ${higher?.crf}. Nothing about it uploads — it is a deterministic pick from your own plan, not an AI guess.`;
}
