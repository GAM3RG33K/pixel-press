import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  CheckCheck,
  ChevronLeft,
  CircleCheck,
  FileVideo,
  Folder,
  FolderOpen,
  Loader2,
  SlidersHorizontal,
  X,
  Zap,
} from "lucide-react";
import type { VideoMetadata } from "@/types/media";
import { Button } from "@/components/ui/button";
import { isOutputLargerError, nativeCapabilities, nativeEncodeFile } from "@/lib/ffmpeg/native-engine";
import { resolveFallbackCodec } from "@/lib/ffmpeg/encoder-inventory";
import type { EncoderCapabilities } from "@/types/media";
import { isTauri, tauriApi, checkLlm } from "@/lib/tauri";
import { parseFfprobeJson } from "@/lib/ffmpeg/ffprobe-parser";
import { useAiMode } from "@/lib/ai/use-ai-mode";
import { useLlmStatus } from "@/lib/use-llm-status";
import { IntentBar } from "@/components/intent-bar";
import { resolveRecipe } from "@/lib/ai/plan";
import { PlanReview } from "@/components/plan-review";
import { ModelRequiredModal } from "@/components/model-required-modal";
import { useUserPresets } from "@/lib/use-user-presets";
import type { EncodeRecipe, RecipeSources } from "@/lib/ffmpeg/recipe";
import { diag, captureError } from "@/lib/diagnostics";
import { cn } from "@/lib/utils";
import { Marquee } from "@/components/marquee";
import { etaFromProgress, formatBytes, formatRemaining, formatSizeRange } from "@/lib/format";
import { Disclosure, Segmented } from "@/features/compress/studio/controls";
import { QUALITY_TIERS, shiftCrf, type QualityTier } from "@/lib/quality-tier";
import { logBeforeAfter } from "@/lib/compare-log";
import { registerTask, updateTask, completeTask, failTask, cancelTask } from "@/lib/tasks/registry";
import { estimateSizeBytes } from "@/lib/workflow";
import {
  applyIntentConstraints,
  parseIntentConstraints,
  recipeFromPlan,
  resolveOutputContainer,
  extensionFor,
} from "@/lib/ffmpeg/recipe";
import { evaluateRules } from "@/skills/compress-video-rules";
import { growthReason, predictGrowth, type GrowthPrediction } from "@/lib/growth";

interface OptimizeCandidate {
  /** Browser flow only: the picked File. */
  file?: File | undefined;
  filePath: string;
  /** Tauri flow: absolute path on disk. */
  absolutePath?: string;
  /** Tauri flow: path relative to the picked folder root. */
  relPath?: string;
  size: number;
  name: string;
  tagIndex: number;
  line: number;
  sourceFilePath: string;
  /** File media kind if this is actually a binary video file. */
  kind: "video" | "source-ref";
  /** Optional metadata if we probed this file. */
  metadata?: VideoMetadata | undefined;
  /** "larger": the copy was heading past the original's size, so it was stopped and deleted. */
  status: "pending" | "encoding" | "done" | "failed" | "skipped" | "larger";
  /** Projected size of the discarded copy when status is "larger". */
  largerBytes?: number | undefined;
  /** Unchecked automatically because a new copy would likely be bigger. */
  autoSkipped?: boolean | undefined;
  /** 0–100 while encoding (real-time from encoder output). */
  progress?: number | undefined;
  /** When the current encode started (for remaining-time estimates). */
  encodeStartedAt?: number | undefined;
  outputFileName?: string | undefined;
  /** Tauri flow: absolute path of the produced file. */
  outputAbsPath?: string;
  /** Browser flow only: in-memory encoded bytes (small wasm outputs). */
  outputBlob?: Blob | undefined;
  outputBytes?: number | undefined;
  /** Per-file recipe override; wins over the folder-level plan. */
  config?: EncodeRecipe | undefined;
  /** Source tags for the per-file recipe (badges shown in the popup). */
  configSources?: RecipeSources | undefined;
  error?: string | undefined;
  /** Included in the next run (default true). */
  selected?: boolean | undefined;
  /** Part of the run currently in progress. */
  inBatch?: boolean | undefined;
}

export function OptimizeView({
  onBack,
  initialFolder,
  folderNonce = 0,
}: {
  onBack?: () => void;
  /** Routed from the press home: the dropped folder or loose files. */
  initialFolder?: { files?: File[]; tauriPath?: string; tauriPaths?: string[] } | null;
  folderNonce?: number;
} = {}) {
  const [candidates, setCandidates] = useState<OptimizeCandidate[]>([]);
  const [checkUp, setCheckUp] = useState<"idle" | "running" | "done">("idle");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [optimizeIntent, setOptimizeIntent] = useState("");
  const [pickedDir, setPickedDir] = useState<string | null>(null);
  const [qualityTier, setQualityTier] = useState<QualityTier>("balanced");
  const [outputRoot, setOutputRoot] = useState<string | null>(null);
  /** Which growth notices the user has closed. */
  const [dismissedNotices, setDismissedNotices] = useState<{ predicted: boolean; larger: boolean }>({ predicted: false, larger: false });
  const autoSkipAppliedRef = useRef(false);
  /** Encoders in the native ffmpeg; H.265 falls back to H.264 when missing. */
  const capabilitiesRef = useRef<EncoderCapabilities | null>(null);
  useEffect(() => {
    if (!isTauri()) return;
    nativeCapabilities()
      .then((caps) => { capabilitiesRef.current = caps; })
      .catch(() => undefined);
  }, []);
  const pickedDirRef = useRef<string | null>(null);
  const outputRootRef = useRef<string | null>(null);
  const aiMode = useAiMode();
  const { presets: userPresets, advancedMode, setAdvancedMode, applyPreset, savePreset, deletePreset } = useUserPresets();
  const [recipeResult, setRecipeResult] = useState<import("@/lib/ai/plan").ResolvedRecipeResult | null>(null);
  const [override, setOverride] = useState<{ recipe: EncodeRecipe; sources: RecipeSources } | null>(null);
  const [showModelModal, setShowModelModal] = useState(false);
  /** Index of the file whose per-file config popup is open (null = closed). */
  const [configIndex, setConfigIndex] = useState<number | null>(null);
  const [runningIntent, setRunningIntent] = useState(false);
  const [aiNote, setAiNote] = useState<string | null>(null);
  const bestEffortRef = useRef(false);
  const llmStatus = useLlmStatus();
  const batchStartedAtRef = useRef<number | null>(null);
  const pendingModelActionRef = useRef<(() => void) | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  /** Set when the user cancels a bulk run; checked between queue iterations. */
  const bulkCancelledRef = useRef(false);
  /** Registry batch task id + counters for a bulk run (null for single-file encodes). */
  const batchTaskRef = useRef<string | null>(null);
  const batchDoneRef = useRef(0);
  const batchTotalRef = useRef(0);
  const batchFailedRef = useRef(0);

  const loadFromPath = useCallback(async (dir: string) => {
    if (!isTauri()) return;
    pickedDirRef.current = dir;
    setPickedDir(dir);
    outputRootRef.current = null;
    setOutputRoot(null);

    const entries = await tauriApi.fsReadDir(dir);
    const sep = dir.includes(String.fromCharCode(92)) ? String.fromCharCode(92) : "/";
    const normDir = dir.endsWith(sep) ? dir : dir + sep;
    const videos = entries.filter(
      (entry) => entry.kind === "file" && /\.(mp4|webm|mov|mkv|avi)$/i.test(entry.path),
    );
    const built: OptimizeCandidate[] = videos.map((entry) => {
      const rel = entry.path.startsWith(normDir) ? entry.path.slice(normDir.length) : entry.path;
      const name = entry.path.split(/[/\\]/).pop() ?? entry.path;
      return {
        filePath: rel,
        relPath: rel,
        absolutePath: entry.path,
        size: entry.size,
        name,
        tagIndex: 0,
        line: 1,
        sourceFilePath: "local asset",
        kind: "video" as const,
        status: "pending" as const,
      };
    });
    bulkCancelledRef.current = false;
    setCheckUp("idle");
    autoSkipAppliedRef.current = false;
    setDismissedNotices({ predicted: false, larger: false });
    setCandidates(built);
  }, []);

  const loadFromPaths = useCallback(async (paths: string[]) => {
    pickedDirRef.current = null;
    setPickedDir(null);
    outputRootRef.current = null;
    setOutputRoot(null);
    const built: OptimizeCandidate[] = [];
    for (const p of paths) {
      const name = p.split(/[/\\]/).pop() ?? p;
      let size = 0;
      try {
        const stat = await (await import("@tauri-apps/plugin-fs")).stat?.(p);
        size = Number(stat?.size ?? 0);
      } catch {
        size = 0;
      }
      built.push({
        filePath: name,
        relPath: name,
        absolutePath: p,
        size,
        name,
        tagIndex: 0,
        line: 1,
        sourceFilePath: "local asset",
        kind: "video" as const,
        status: "pending" as const,
      });
    }
    bulkCancelledRef.current = false;
    setCheckUp("idle");
    autoSkipAppliedRef.current = false;
    setDismissedNotices({ predicted: false, larger: false });
    setCandidates(built);
  }, []);

  // Route from the press home: dropped folder / loose files load once per route.
  const lastFolderNonceRef = useRef(0);
  useEffect(() => {
    if (!initialFolder || lastFolderNonceRef.current === folderNonce) return;
    lastFolderNonceRef.current = folderNonce;
    if (initialFolder.tauriPath) {
      loadFromPath(initialFolder.tauriPath).catch((caught: unknown) => {
        const normalized = captureError(caught);
        diag.error('optimize', `native directory scan failed: ${normalized.message}`, { stack: normalized.stack });
        setError(`Could not scan folder: ${normalized.message}`);
      });
      return;
    }
    if (initialFolder.tauriPaths?.length) {
      void loadFromPaths(initialFolder.tauriPaths);
      return;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFolder, folderNonce, loadFromPath, loadFromPaths]);

  const handleDirectory = useCallback(async () => {
    try {
      const dir = await tauriApi.pickFolder();
      if (!dir) return;
      await loadFromPath(dir);
    } catch (caught) {
      const normalized = captureError(caught);
      diag.error('optimize', `native directory scan failed: ${normalized.message}`, { stack: normalized.stack });
      setError(`Could not scan folder: ${normalized.message}`);
    }
  }, [loadFromPath]);

  // Display recipe for the review table — resolved from the first probed candidate.
  // Encode resolves per file (AI may tailor per file); user hand-edits/presets apply uniformly via `override`.
  const firstProbed = useMemo(() => candidates.find((c) => c.metadata)?.metadata ?? null, [candidates]);
  useEffect(() => {
    if (!firstProbed) {
      setRecipeResult(null);
      return;
    }
    let cancelled = false;
    // Live preview uses the rule engine only — the LLM runs on explicit "Run intent".
    resolveRecipe(firstProbed, optimizeIntent.trim() || undefined, "rule-engine").then((result) => {
      if (!cancelled) setRecipeResult(result);
    });
    return () => {
      cancelled = true;
    };
  }, [firstProbed, optimizeIntent]);

  // Intent edit releases the preset/hand-edit override
  const lastOptimizeIntentRef = useRef(optimizeIntent);
  useEffect(() => {
    if (lastOptimizeIntentRef.current !== optimizeIntent) {
      lastOptimizeIntentRef.current = optimizeIntent;
      setOverride(null);
      bestEffortRef.current = false;
    }
  }, [optimizeIntent]);

  /** Explicit "Run intent" — the only path that spends an on-device LLM call. */
  const runIntent = useCallback(async () => {
    if (!firstProbed || !optimizeIntent.trim()) return;
    setRunningIntent(true);
    setAiNote(null);
    try {
      const resolved = await resolveRecipe(firstProbed, optimizeIntent.trim(), aiMode === "rule-engine" ? "smollm2-360m" : aiMode);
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
  }, [firstProbed, optimizeIntent, aiMode]);

  const effectiveRecipeForChips: EncodeRecipe = override?.recipe ?? recipeResult?.recipe ?? {
    targetCodec: "h264",
    crf: 26,
    outputContainer: "auto",
    audioHandling: "copy",
    subtitleHandling: { mode: "copy" },
    stripMetadata: false,
    faststart: true,
  };
  const effectiveSourcesForChips: RecipeSources = override?.sources ?? recipeResult?.sources ?? {};

  const intentChips = useMemo(() => {
    if (llmStatus.status !== "ready" || advancedMode) return [];
    const codecLabel =
      effectiveRecipeForChips.targetCodec === "vp9" ? "VP9"
      : effectiveRecipeForChips.targetCodec === "h265" ? "H.265"
      : effectiveRecipeForChips.targetCodec === "av1" ? "AV1"
      : "H.264";
    const chips: { id: string; label: string; onClick: () => void }[] = [
      {
        id: "vp9",
        label: "Switch to WebM (VP9)",
        onClick: () => setOverride({ recipe: { ...effectiveRecipeForChips, targetCodec: "vp9" }, sources: { ...effectiveSourcesForChips, targetCodec: "you" } }),
      },
      {
        id: "h264",
        label: "Switch to MP4 (H.264)",
        onClick: () => setOverride({ recipe: { ...effectiveRecipeForChips, targetCodec: "h264" }, sources: { ...effectiveSourcesForChips, targetCodec: "you" } }),
      },
      {
        id: "audio-toggle",
        label: effectiveRecipeForChips.audioHandling === "strip" ? "Restore audio" : "Strip audio",
        onClick: () =>
          setOverride({
            recipe: { ...effectiveRecipeForChips, audioHandling: effectiveRecipeForChips.audioHandling === "strip" ? "copy" : "strip" },
            sources: { ...effectiveSourcesForChips, audioHandling: "you" },
          }),
      },
      {
        id: "1080p",
        label: "Cap at 1080p",
        onClick: () => setOverride({ recipe: { ...effectiveRecipeForChips, targetScale: { width: 1920, height: 1080 } }, sources: { ...effectiveSourcesForChips, targetScale: "you" } }),
      },
      {
        id: "crf-small",
        label: "Smaller file (CRF +4)",
        onClick: () => setOverride({ recipe: { ...effectiveRecipeForChips, crf: Math.min(51, effectiveRecipeForChips.crf + 4) }, sources: { ...effectiveSourcesForChips, crf: "you" } }),
      },
      {
        id: "crf-quality",
        label: "Cleaner (CRF −4)",
        onClick: () => setOverride({ recipe: { ...effectiveRecipeForChips, crf: Math.max(0, effectiveRecipeForChips.crf - 4) }, sources: { ...effectiveSourcesForChips, crf: "you" } }),
      },
    ];
    return chips.filter((chip) => !((chip.id === "vp9" && codecLabel === "VP9") || (chip.id === "h264" && codecLabel === "H.264")));
  }, [llmStatus.status, advancedMode, effectiveRecipeForChips, effectiveSourcesForChips]);

  /** Recipe shown in the per-file config popup — candidate override wins over folder plan. */
  const configFor = useCallback(
    (index: number): { recipe: EncodeRecipe; sources: RecipeSources } => {
      const candidate = candidates[index];
      const globalRecipe: EncodeRecipe = override?.recipe ?? recipeResult?.recipe ?? {
        targetCodec: "h264",
        crf: 26,
        outputContainer: "auto",
        audioHandling: "copy",
        subtitleHandling: { mode: "copy" },
        stripMetadata: false,
        faststart: true,
      };
      const globalSources: RecipeSources = override?.sources ?? recipeResult?.sources ?? {};
      if (candidate?.config) {
        return { recipe: candidate.config, sources: candidate.configSources ?? {} };
      }
      return { recipe: globalRecipe, sources: globalSources };
    },
    [candidates, override, recipeResult],
  );

  /** Apply a per-file recipe to ONE row (or ALL rows when `all` is set). */
  const applyFileConfig = useCallback((index: number, recipe: EncodeRecipe, sources: RecipeSources, all: boolean) => {
    setCandidates((prev) =>
      prev.map((c, i) =>
        all || i === index
          ? { ...c, config: { ...recipe }, configSources: { ...sources } }
          : c,
      ),
    );
  }, []);

  /** Clear the per-file override (row returns to the folder plan). */
  const clearFileConfig = useCallback((index: number) => {
    setCandidates((prev) =>
      prev.map((c, i) =>
        i === index ? { ...c, config: undefined, configSources: undefined } : c,
      ),
    );
  }, []);

  const effectiveRecipe: EncodeRecipe = override?.recipe ?? recipeResult?.recipe ?? {
    targetCodec: "h264",
    crf: 26,
    outputContainer: "auto",
    audioHandling: "copy",
    subtitleHandling: { mode: "copy" },
    stripMetadata: false,
    faststart: true,
  };
  const effectiveSources: RecipeSources = override?.sources ?? recipeResult?.sources ?? {};

  /** Folder Check-Up: probe every candidate so rows can show codec/res/bitrate and an estimated saving. */
  const runCheckUp = useCallback(async () => {
    setCheckUp("running");
    for (let i = 0; i < candidates.length; i += 1) {
      const candidate = candidates[i];
      if (!candidate || candidate.metadata) continue;
      try {
        let metadata: VideoMetadata | null = null;
        if (candidate.absolutePath) {
          const raw = await tauriApi.ffprobeJson(candidate.absolutePath);
          metadata = parseFfprobeJson(raw, candidate.name, candidate.size);
        }
        const found = metadata;
        if (found) {
          setCandidates((prev) =>
            prev.map((c, idx) => (idx === i ? { ...c, metadata: found } : c)),
          );
        }
      } catch (caught) {
        diag.warn("optimize.checkup", "probe failed for candidate", {
          index: i,
          error: caught instanceof Error ? caught.message : String(caught),
        });
      }
    }
    setCheckUp("done");
  }, [candidates]);

  // Read every video's details as soon as the list loads (headers only — fast).
  useEffect(() => {
    if (checkUp === "idle" && candidates.length > 0) void runCheckUp();
  }, [checkUp, candidates.length, runCheckUp]);

  /** True when intent demands beyond rule-engine coverage and no local model is available. */
  const shouldAskForModel = useCallback(async (): Promise<boolean> => {
    if (bestEffortRef.current || override) return false;
    const constraints = parseIntentConstraints(optimizeIntent.trim(), null);
    if (!constraints.unhandled) return false;
    if (aiMode === "rule-engine") return true;
    try {
      const status = await checkLlm("smollm2-360m");
      return !status.ready;
    } catch {
      return true;
    }
  }, [aiMode, optimizeIntent, override]);

  const optimizeOne = useCallback(async (index: number, bulk: boolean = false): Promise<void> => {
    const candidate = candidates[index];
    if (!candidate) return;

    let singleTaskId: string | null = null;
    if (!bulk && !batchTaskRef.current) {
      singleTaskId = registerTask({
        workbench: "optimize",
        label: `Optimize · ${candidate.name}`,
        stage: "Encoding…",
        progress: 0,
        cancel: () => abortRef.current?.abort(),
      });
    }
    const activeTaskId = batchTaskRef.current ?? singleTaskId;

    if (await shouldAskForModel()) {
      pendingModelActionRef.current = () => void optimizeOne(index, bulk);
      setShowModelModal(true);
      return;
    }
    abortRef.current?.abort();
    abortRef.current = new AbortController();

    const setItemProgress = (progress: number) => {
      const clamped = Math.max(0, Math.min(100, progress));
      if (activeTaskId) {
        if (batchTaskRef.current) {
          const total = batchTotalRef.current || 1;
          const overall = Math.round(((batchDoneRef.current + clamped / 100) / total) * 100);
          updateTask(activeTaskId, {
            stage: `${batchDoneRef.current + 1} of ${total} · ${candidate.name}`,
            progress: overall,
          });
        } else {
          updateTask(activeTaskId, { progress: clamped, stage: `Encoding ${candidate.name}` });
        }
      }
      setCandidates((prev) =>
        prev.map((c, i) => (i === index ? { ...c, progress: clamped } : c)),
      );
    };

    try {
      setCandidates((prev) =>
        prev.map((c, i) =>
          i === index ? { ...c, status: "encoding" as const, progress: 0, encodeStartedAt: Date.now() } : c,
        ),
      );

      const fileName = candidate.name;
      const base = fileName.replace(/\.[^./]+$/, "");
      const isFileMode = Boolean(candidate.absolutePath);
      if (!isFileMode) {
        throw new Error("candidate lost its absolute path — native shell required");
      }

      // Probe duration up front so percent progress is accurate (native ffprobe when available).
      let durationSeconds = 3;
      let metadata: import("@/types/media").VideoMetadata | null = null;
      try {
        const absPath = candidate.absolutePath!;
        const raw = await tauriApi.ffprobeJson(absPath);
        metadata = parseFfprobeJson(raw, fileName, candidate.size);
        durationSeconds = Math.max(0.1, metadata.duration);
      } catch (probeError) {
        diag.warn("optimize", "duration probe failed — progress will be approximate", {
          index,
          error: probeError instanceof Error ? probeError.message : String(probeError),
        });
      }

      // Per-file config > folder override > per-file resolve.
      let codec: "h264" | "vp9" | "h265" = "h264";
      let crf = 26;
      let recipe: EncodeRecipe = {
        targetCodec: "h264",
        crf: 26,
        outputContainer: "auto",
        audioHandling: "strip",
        subtitleHandling: { mode: "copy" },
        stripMetadata: false,
        faststart: true,
      };
      if (candidate.config) {
        recipe = { ...candidate.config };
      } else if (metadata) {
        if (override) {
          recipe = { ...override.recipe };
        } else {
          const resolved = await resolveRecipe(metadata, optimizeIntent.trim() || undefined, aiMode);
          recipe = resolved.recipe;
        }
      }
      if (candidate.config || metadata) {
        codec = recipe.targetCodec === "vp9" ? "vp9" : recipe.targetCodec === "h265" ? "h265" : "h264";
        crf = shiftCrf(recipe.crf, codec, qualityTier);
        const caps = capabilitiesRef.current;
        if (caps) {
          const resolvedCodec = resolveFallbackCodec(codec, caps);
          if (resolvedCodec.fellBack && resolvedCodec.codec !== "av1") {
            diag.warn("optimize", `${codec} encoder unavailable — using ${resolvedCodec.codec}`, { index });
            codec = resolvedCodec.codec;
          }
        }
      }
      const subIndices =
        recipe.subtitleHandling.mode === "only" && metadata
          ? (metadata.subtitleStreams ?? [])
              .filter((s) =>
                recipe.subtitleHandling.mode === "only" &&
                recipe.subtitleHandling.languages.includes((s.lang ?? "").toLowerCase()),
              )
              .map((s) => s.index)
          : undefined;
      const effectiveDuration =
        recipe.trimEnd !== undefined
          ? Math.max(0.1, recipe.trimEnd - (recipe.trimStart ?? 0))
          : durationSeconds;
      const recipeContainer = resolveOutputContainer(recipe, metadata);
      const ext = recipeContainer === "auto" ? (codec === "vp9" ? "webm" : "mp4") : extensionFor(recipeContainer);
      const faststart = recipe.faststart && (ext === "mp4" || ext === "mov");
      const planOutputName = `${base}_optimized.${ext}`;

      if (isFileMode) {
        // Bulk: folder mirror (pixel-pressed-{timestamp}/). Single: file_optimized.ext next to the source.
        const rel = candidate.relPath ?? fileName;
        const relDirOf = (p: string) =>
          p.includes("/")
            ? p.slice(0, p.lastIndexOf("/"))
            : p.includes(String.fromCharCode(92))
              ? p.slice(0, p.lastIndexOf(String.fromCharCode(92)))
              : "";
        let outAbsPath: string;
        let displayOut = planOutputName;
        const getFinalPath = async (p: string) => {
          const { invoke } = await import("@tauri-apps/api/core");
          return invoke<string>("next_available_path", { path: p });
        };
        if (bulk) {
          const root = ensurePixelPressedRoot(pickedDirRef.current, outputRootRef.current);
          outputRootRef.current = root;
          setOutputRoot(root);
          outAbsPath = await getFinalPath(joinRelative(root, rel, planOutputName));
          const relDir = relDirOf(rel);
          const finalName = outAbsPath.split(/[/\\]/).pop() ?? planOutputName;
          displayOut = relDir ? `${relDir}/${finalName}` : finalName;
        } else {
          const absPath = candidate.absolutePath!;
          const dir = absPath.includes(String.fromCharCode(92))
            ? absPath.slice(0, absPath.lastIndexOf(String.fromCharCode(92)))
            : absPath.slice(0, absPath.lastIndexOf("/"));
          const sep = absPath.includes(String.fromCharCode(92)) ? String.fromCharCode(92) : "/";
          outAbsPath = await getFinalPath(`${dir}${sep}${planOutputName}`);
          displayOut = outAbsPath.split(/[/\\]/).pop() ?? planOutputName;
        }
        const done = await nativeEncodeFile({
          inputPath: candidate.absolutePath!,
          outputPath: outAbsPath,
          codec,
          crf,
          durationSeconds: effectiveDuration,
          stripAudio: recipe.audioHandling === "strip",
          audioHandling: recipe.audioHandling,
          subtitleHandling: recipe.subtitleHandling,
          ...(subIndices !== undefined ? { subtitleStreamIndices: subIndices } : {}),
          stripMetadata: recipe.stripMetadata,
          ...(recipe.trimStart !== undefined ? { trimStart: recipe.trimStart } : {}),
          ...(recipe.trimEnd !== undefined ? { trimEnd: recipe.trimEnd } : {}),
          faststart,
          // Never keep a copy that is bigger than the original.
          maxOutputBytes: candidate.size,
          signal: abortRef.current.signal,
          onProgress: setItemProgress,
        });
        logBeforeAfter({
          label: `Optimize · ${candidate.name}`,
          inputFileName: candidate.name,
          inputBytes: candidate.size,
          outputBytes: done.sizeBytes,
          codec,
          crf,
          container: ext,
          encodeMs: done.durationMs,
          metadata: metadata ?? candidate.metadata ?? null,
          outputScale: recipe.targetScale,
          audioHandling: recipe.audioHandling,
          subtitleHandling: recipe.subtitleHandling,
          stripMetadata: recipe.stripMetadata,
        });
        if (batchTaskRef.current) {
          batchDoneRef.current += 1;
          updateTask(batchTaskRef.current, {
            stage: `${batchDoneRef.current} of ${batchTotalRef.current} · done`,
          });
        } else if (singleTaskId) {
          completeTask(singleTaskId);
        }
        setCandidates((prev) =>
          prev.map((c, i) =>
            i === index
              ? { ...c, status: "done" as const, progress: 100, outputFileName: displayOut, outputAbsPath: outAbsPath, outputBytes: done.sizeBytes }
              : c,
          ),
        );
        diag.info("optimize", "file encoded to pixel-pressed folder", { input: candidate.absolutePath, output: outAbsPath });
        return;
      }

    } catch (caught) {
      if (isOutputLargerError(caught)) {
        diag.info("optimize", "copy would be larger than the original — kept the original", {
          index,
          sourceBytes: candidate.size,
          projectedBytes: caught.projectedBytes,
          stoppedAtProgress: caught.stoppedAtProgress,
        });
        setCandidates((prev) =>
          prev.map((c, i) =>
            i === index ? { ...c, status: "larger" as const, progress: undefined, largerBytes: caught.projectedBytes } : c,
          ),
        );
        setDismissedNotices((prev) => ({ ...prev, larger: false }));
        if (batchTaskRef.current) {
          batchDoneRef.current += 1;
        } else if (singleTaskId) {
          completeTask(singleTaskId);
        }
        return;
      }
      const aborted =
        (caught instanceof DOMException && caught.name === "AbortError") ||
        (caught instanceof Error && /abort/i.test(caught.message));
      if (aborted) {
        diag.info("optimize", "candidate encode cancelled", { index });
        setCandidates((prev) =>
          prev.map((c, i) =>
            i === index ? { ...c, status: "skipped" as const, progress: undefined } : c,
          ),
        );
        if (batchTaskRef.current) {
          batchDoneRef.current += 1;
        } else if (singleTaskId) {
          cancelTask(singleTaskId);
        }
        return;
      }
      const normalized = captureError(caught);
      const message = normalized.message;
      if (batchTaskRef.current) {
        batchFailedRef.current += 1;
        batchDoneRef.current += 1;
      } else if (singleTaskId) {
        failTask(singleTaskId, message);
      }
      diag.error('optimize', `candidate encode failed: ${normalized.message}`, {
        index,
        stack: normalized.stack,
      });
      setCandidates((prev) =>
        prev.map((c, i) =>
          i === index ? { ...c, status: "failed" as const, progress: undefined, error: message } : c,
        ),
      );
    }
  }, [candidates, aiMode, override, optimizeIntent, shouldAskForModel, qualityTier]);

  const optimizeAll = useCallback(async () => {
    const ask = await shouldAskForModel();
    if (ask) {
      pendingModelActionRef.current = () => void optimizeAll();
      setShowModelModal(true);
      return;
    }
    bulkCancelledRef.current = false;
    batchStartedAtRef.current = Date.now();
    setWorking(true);
    setError(null);
    const queued = (c: OptimizeCandidate) =>
      c.selected !== false && (c.status === "pending" || c.status === "skipped" || c.status === "failed");
    const pendingCountLocal = candidates.filter(queued).length;
    setCandidates((prev) => prev.map((c) => ({ ...c, inBatch: queued(c) })));
    batchDoneRef.current = 0;
    batchFailedRef.current = 0;
    batchTotalRef.current = pendingCountLocal;
    batchTaskRef.current = registerTask({
      workbench: "optimize",
      label: "Optimize · batch",
      stage: `0 of ${pendingCountLocal} · starting…`,
      progress: 0,
      cancel: () => cancelAll(),
    });
    try {
      for (let i = 0; i < candidates.length; i += 1) {
        if (bulkCancelledRef.current) {
          diag.info("optimize", "bulk run cancelled by user");
          break;
        }
        const row = candidates[i];
        if (!row || !queued(row)) continue;
        await optimizeOne(i, true);
        // Trigger a fresh scan by fresh identity
        setCandidates((prev) => [...prev]);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    } finally {
      const id = batchTaskRef.current;
      batchTaskRef.current = null;
      if (id) {
        if (bulkCancelledRef.current) cancelTask(id);
        else if (batchFailedRef.current > 0) failTask(id, `${batchFailedRef.current} file(s) failed`);
        else completeTask(id);
      }
      setWorking(false);
    }
  }, [candidates, optimizeOne, shouldAskForModel]);

  const cancelCurrent = useCallback(() => {
    diag.info("optimize", "cancel requested for current encode");
    abortRef.current?.abort();
  }, []);

  const cancelAll = useCallback(() => {
    bulkCancelledRef.current = true;
    diag.info("optimize", "cancel-all requested");
    abortRef.current?.abort();
  }, []);

  const totalBytes = useMemo(() => candidates.reduce((acc, c) => acc + c.size, 0), [candidates]);
  const doneCount = candidates.filter((c) => c.status === "done").length;
  const isSelected = (c: OptimizeCandidate) => c.selected !== false;
  const selectedRows = candidates.filter(isSelected);
  const queueCount = selectedRows.filter((c) => c.status === "pending" || c.status === "failed" || c.status === "skipped").length;
  const batchRows = working ? candidates.filter((c) => c.inBatch) : [];
  const batchFinished = batchRows.filter((c) => c.status === "done" || c.status === "failed" || c.status === "skipped" || c.status === "larger").length;
  const batchProgress = batchRows.length
    ? batchRows.reduce(
        (sum, c) =>
          sum + (c.status === "done" || c.status === "failed" || c.status === "skipped" || c.status === "larger" ? 100 : c.status === "encoding" ? c.progress ?? 0 : 0),
        0,
      ) / batchRows.length
    : 0;
  const savedBytes = candidates.reduce(
    (acc, c) => acc + (c.status === "done" && c.outputBytes !== undefined ? Math.max(0, c.size - c.outputBytes) : 0),
    0,
  );

  /**
   * The recipe a row will actually be encoded with: per-file config > folder
   * override > the rule engine for this file's own details (same as the encode
   * path) > the folder plan.
   */
  const plannedRecipeFor = (c: OptimizeCandidate): EncodeRecipe => {
    if (c.config) return c.config;
    if (override) return override.recipe;
    if (c.metadata && recipeResult?.used !== "ai") {
      const intent = optimizeIntent.trim();
      return applyIntentConstraints(recipeFromPlan(evaluateRules(c.metadata, intent || undefined), "rule-engine"), intent, c.metadata).recipe;
    }
    return effectiveRecipe;
  };
  const plannedEncodeFor = (c: OptimizeCandidate, tier: QualityTier = qualityTier) => {
    const recipe = plannedRecipeFor(c);
    const codec = recipe.targetCodec === "vp9" ? "vp9" : recipe.targetCodec === "h265" ? "h265" : "h264";
    return { recipe, codec, crf: shiftCrf(recipe.crf, codec, tier) } as const;
  };
  /** Estimated output bytes for one row, shifted by the quality tier. */
  const estimateFor = (c: OptimizeCandidate): number => {
    const { codec, crf } = plannedEncodeFor(c);
    return estimateSizeBytes(c.size, crf, codec);
  };
  /** Whether a new copy of this row would likely be bigger than the original. */
  const growthFor = (c: OptimizeCandidate, tier: QualityTier = qualityTier): GrowthPrediction | null => {
    if (!c.metadata) return null;
    const { recipe, codec, crf } = plannedEncodeFor(c, tier);
    return predictGrowth(c.metadata, codec, crf, recipe.targetScale);
  };
  const pendingSelected = selectedRows.filter((c) => c.status !== "done");
  const estSaved = pendingSelected.reduce(
    (acc, c) => acc + (growthFor(c)?.likely ? 0 : Math.max(0, c.size - estimateFor(c))),
    0,
  );
  const largerRows = candidates.filter((c) => c.status === "larger");
  const predictedRows = candidates.filter(
    (c) => c.autoSkipped && !isSelected(c) && c.status === "pending" && growthFor(c)?.likely,
  );
  const predictedExample = predictedRows[0] ? growthFor(predictedRows[0]) : null;

  // Once every video has been read, uncheck the ones a new copy would likely grow.
  useEffect(() => {
    if (checkUp !== "done" || autoSkipAppliedRef.current) return;
    autoSkipAppliedRef.current = true;
    setCandidates((prev) =>
      prev.map((c) =>
        c.status === "pending" && c.selected !== false && growthFor(c)?.likely
          ? { ...c, selected: false, autoSkipped: true }
          : c,
      ),
    );
    // growthFor reads the current plan; this runs once per loaded folder.
  }, [checkUp]);

  const includePredicted = () =>
    setCandidates((prev) =>
      prev.map((c) => (predictedRows.some((r) => r.filePath === c.filePath) ? { ...c, selected: true } : c)),
    );
  /** Rows that would shrink at Smaller quality (only offered when some would). */
  const shrinkAtSmaller = qualityTier === "smaller" ? [] : predictedRows.filter((c) => !growthFor(c, "smaller")?.likely);
  const usePredictedAtSmaller = () => {
    setQualityTier("smaller");
    setCandidates((prev) =>
      prev.map((c) => (shrinkAtSmaller.some((r) => r.filePath === c.filePath) ? { ...c, selected: true } : c)),
    );
  };
  const retryLargerAtSmaller = () => {
    setQualityTier("smaller");
    setCandidates((prev) =>
      prev.map((c) => (c.status === "larger" ? { ...c, status: "pending" as const, selected: true, largerBytes: undefined } : c)),
    );
    setDismissedNotices((prev) => ({ ...prev, larger: true }));
  };
  const allChecked = candidates.length > 0 && candidates.every(isSelected);
  const someChecked = !allChecked && candidates.some(isSelected);

  const folderName = pickedDir
    ? pickedDir.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || pickedDir
    : candidates.length > 0
      ? `${candidates.length} videos`
      : "";
  const finishedRun = !working && doneCount + largerRows.length > 0 && queueCount === 0;
  const revealOutput = () => {
    if (outputRoot) void import("@tauri-apps/api/core").then((m) => m.invoke("reveal_path", { path: outputRoot }));
  };

  if (candidates.length === 0) {
    return (
      <section aria-labelledby="optimize-view" className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
        <FolderOpen className="size-10 text-primary" strokeWidth={1.6} aria-hidden />
        <h2 id="optimize-view" className="text-2xl font-semibold tracking-tight">Compress a folder</h2>
        <p className="max-w-sm text-sm text-muted-foreground">
          Pick a folder of videos. Smaller copies go into a new folder next to it; your originals stay untouched.
        </p>
        {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
        <div className="mt-2 flex gap-3">
          {onBack ? (
            <Button variant="secondary" size="lg" onClick={onBack}>
              Back
            </Button>
          ) : null}
          <Button size="lg" onClick={() => void handleDirectory()}>
            Choose folder…
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section aria-labelledby="optimize-view" className="flex h-full min-h-0 flex-col">
      {/* ── Header ───────────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-start justify-between gap-4 px-8 pb-5 pt-7">
        <div className="flex min-w-0 items-start gap-2">
          {onBack ? (
            <button
              type="button"
              onClick={onBack}
              aria-label="Back to home"
              title="Back"
              className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <ChevronLeft className="size-5" aria-hidden />
            </button>
          ) : null}
          <Folder className="mt-1 size-6 shrink-0 text-primary" strokeWidth={1.7} aria-hidden />
          <div className="min-w-0">
            <h2 id="optimize-view" className="text-[22px] font-semibold leading-tight tracking-tight">
              <Marquee title={pickedDir ?? folderName}>{folderName}</Marquee>
            </h2>
            <p className="mt-1 text-[13px] tabular-nums text-muted-foreground">
              {candidates.length} {candidates.length === 1 ? "video" : "videos"} · {formatBytes(totalBytes)}
              {checkUp === "running" ? " · reading details…" : ""}
            </p>
          </div>
        </div>
        <div className="w-[320px] max-w-full">
          <Segmented label="Quality" value={qualityTier} options={QUALITY_TIERS} onChange={setQualityTier} disabled={working} />
        </div>
      </div>

      {/* ── Growth notices ───────────────────────────────────────────────── */}
      {!working && largerRows.length > 0 && !dismissedNotices.larger ? (
        <GrowthNotice
          title={`${largerRows.length} ${largerRows.length === 1 ? "copy was" : "copies were"} bigger than the original`}
          body={`${largerRows.length === 1 ? "It was" : "They were"} stopped and deleted, so nothing larger was saved. Your originals are untouched. These videos are already compressed efficiently; the Smaller quality setting may still shrink them, with some loss in detail.`}
          actions={
            <>
              {qualityTier !== "smaller" ? (
                <Button size="sm" variant="secondary" onClick={retryLargerAtSmaller}>
                  Retry at Smaller quality
                </Button>
              ) : null}
              <Button size="sm" variant="ghost" onClick={() => setDismissedNotices((prev) => ({ ...prev, larger: true }))}>
                Keep originals
              </Button>
            </>
          }
        />
      ) : null}
      {!working && predictedRows.length > 0 && !dismissedNotices.predicted ? (
        <GrowthNotice
          title={`${predictedRows.length} ${predictedRows.length === 1 ? "video" : "videos"} would likely get bigger`}
          body={`${predictedExample ? growthReason(predictedExample).replace(/;.*$/, "") : "Already compressed efficiently"}, so ${predictedRows.length === 1 ? "it was" : "they were"} left unchecked.${shrinkAtSmaller.length > 0 ? ` At Smaller quality ${shrinkAtSmaller.length === predictedRows.length ? (predictedRows.length === 1 ? "it" : "they") : `${shrinkAtSmaller.length} of them`} should shrink, with some loss in detail.` : ""} Any copy that comes out bigger is stopped and deleted.`}
          actions={
            <>
              {shrinkAtSmaller.length > 0 ? (
                <Button size="sm" variant="secondary" onClick={usePredictedAtSmaller}>
                  Use Smaller quality
                </Button>
              ) : null}
              <Button size="sm" variant={shrinkAtSmaller.length > 0 ? "ghost" : "secondary"} onClick={includePredicted}>
                Include anyway
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setDismissedNotices((prev) => ({ ...prev, predicted: true }))}>
                Dismiss
              </Button>
            </>
          }
        />
      ) : null}

      {/* ── File table ───────────────────────────────────────────────────── */}
      <div className="min-h-0 flex-1 overflow-y-auto px-8">
        <table className="w-full table-fixed border-separate border-spacing-0 text-[13px]">
          <colgroup>
            <col className="w-11" />
            <col />
            <col className="w-[18%]" />
            <col className="w-[12%]" />
            <col className="w-[15%]" />
            <col className="w-[20%]" />
          </colgroup>
          <thead className="sticky top-0 z-10">
            <tr className="text-left text-muted-foreground">
              <th scope="col" className="rounded-l-lg bg-secondary/80 py-2.5 pl-3.5 font-normal">
                <input
                  type="checkbox"
                  aria-label="Select all videos"
                  checked={allChecked}
                  ref={(el) => { if (el) el.indeterminate = someChecked; }}
                  disabled={working}
                  onChange={() => setCandidates((prev) => prev.map((c) => ({ ...c, selected: !allChecked })))}
                  className="size-4 accent-[var(--primary)]"
                />
              </th>
              <th scope="col" className="bg-secondary/80 py-2.5 pl-1 font-normal">File name</th>
              <th scope="col" className="bg-secondary/80 py-2.5 font-normal">Format</th>
              <th scope="col" className="bg-secondary/80 py-2.5 font-normal">Original</th>
              <th scope="col" className="bg-secondary/80 py-2.5 font-normal">Estimate</th>
              <th scope="col" className="rounded-r-lg bg-secondary/80 py-2.5 pr-3 font-normal">Status</th>
            </tr>
          </thead>
          <tbody>
            {candidates.map((candidate, index) => {
              const checked = isSelected(candidate);
              const est = estimateFor(candidate);
              const growth = candidate.status === "pending" ? growthFor(candidate) : null;
              return (
                <tr key={candidate.filePath} className={cn("group", !checked && "text-muted-foreground")}>
                  <td className="border-b border-border/60 py-3 pl-3.5">
                    <input
                      type="checkbox"
                      aria-label={`Include ${candidate.name}`}
                      checked={checked}
                      disabled={working}
                      onChange={() =>
                        setCandidates((prev) => prev.map((c, i) => (i === index ? { ...c, selected: !checked } : c)))
                      }
                      className="size-4 accent-[var(--primary)]"
                    />
                  </td>
                  <td className="border-b border-border/60 py-3 pl-1 pr-4">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <FileVideo className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                      <Marquee title={candidate.filePath} className={cn("font-medium", checked && "text-foreground")}>
                        {candidate.filePath}
                      </Marquee>
                      {candidate.config ? (
                        <span className="shrink-0 rounded bg-primary/15 px-1.5 py-px text-[10px] font-medium text-primary" title="This file has its own settings">
                          Custom
                        </span>
                      ) : null}
                    </div>
                  </td>
                  <td className="border-b border-border/60 py-3 text-muted-foreground">{formatLabel(candidate)}</td>
                  <td className="border-b border-border/60 py-3 tabular-nums">{formatBytes(candidate.size)}</td>
                  <td className="border-b border-border/60 py-3 tabular-nums">
                    {candidate.status === "done" && candidate.outputBytes !== undefined ? (
                      <span className="text-success">{formatBytes(candidate.outputBytes)}</span>
                    ) : candidate.status === "larger" ? (
                      <span className="text-warning" title="Size of the copy that was stopped and deleted">
                        {candidate.largerBytes ? `~${formatBytes(candidate.largerBytes)}` : "Larger"}
                      </span>
                    ) : growth?.likely ? (
                      <span className="text-warning" title={growthReason(growth)}>May grow</span>
                    ) : checked ? (
                      formatSizeRange(est * 0.8, est * 1.2)
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="border-b border-border/60 py-3 pr-3">
                    <div className="flex items-center justify-between gap-2">
                      <RowStatus candidate={candidate} selected={checked} reading={checkUp !== "done"} />
                      <div className="flex shrink-0 items-center">
                        {candidate.status === "encoding" ? (
                          <button
                            type="button"
                            onClick={cancelCurrent}
                            aria-label={`Skip ${candidate.name}`}
                            title="Skip this video"
                            className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                          >
                            <X className="size-4" aria-hidden />
                          </button>
                        ) : candidate.status === "done" && candidate.outputAbsPath ? (
                          <button
                            type="button"
                            onClick={() => { void import("@tauri-apps/api/core").then((m) => m.invoke("reveal_path", { path: candidate.outputAbsPath })); }}
                            aria-label={`Show ${candidate.name} copy in Finder`}
                            title="Show in Finder"
                            className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                          >
                            <FolderOpen className="size-4" aria-hidden />
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={working || !candidate.metadata}
                            onClick={() => setConfigIndex(index)}
                            aria-label={`Settings for ${candidate.name}`}
                            title={candidate.metadata ? "Settings for this video" : "Reading video details…"}
                            className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 disabled:hidden"
                          >
                            <SlidersHorizontal className="size-4" aria-hidden />
                          </button>
                        )}
                      </div>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {/* Folder-wide plan: goal text, plan review, presets. */}
        <div className="mt-4 max-w-2xl pb-6">
          <Disclosure title="Advanced settings">
            <IntentBar
              status={llmStatus.status}
              value={optimizeIntent}
              onChange={setOptimizeIntent}
              presets={[]}
              activePresetId={null}
              onPresetClick={() => undefined}
              onRunIntent={() => void runIntent()}
              running={runningIntent}
              aiNote={aiNote}
              chips={intentChips}
            />
            {firstProbed ? (
              <>
                <PlanReview
                  recipe={effectiveRecipe}
                  sources={effectiveSources}
                  advancedMode={advancedMode}
                  onAdvancedModeChange={setAdvancedMode}
                  onRecipeChange={(next, changed) => {
                    if (changed === "crf") setQualityTier("balanced");
                    setOverride({ recipe: next, sources: { ...effectiveSources, [changed]: "you" } });
                  }}
                  userPresets={userPresets}
                  onApplyPreset={(preset) => setOverride(applyPreset(preset))}
                  onDeletePreset={deletePreset}
                  onSavePreset={(name) => {
                    void savePreset(name, effectiveRecipe);
                  }}
                  metadata={firstProbed}
                  intentNotes={override ? [] : (recipeResult?.intentNotes ?? [])}
                />
                {recipeResult?.error && recipeResult.used === "rule-engine" ? (
                  <p className="rounded-md bg-warning/10 px-2.5 py-1.5 text-[11px] text-warning" role="status">
                    AI plan unavailable — used the rule engine ({recipeResult.error})
                  </p>
                ) : null}
              </>
            ) : (
              <p className="text-xs text-muted-foreground">The plan appears once the first video has been read.</p>
            )}
          </Disclosure>
        </div>
      </div>

      {/* ── Footer ───────────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border/70 bg-inspector px-8 py-4">
        <div className="min-w-0">
          {working ? (
            <>
              <p className="text-[15px] font-medium tabular-nums">
                Compressing {Math.min(batchFinished + 1, batchRows.length)} of {batchRows.length}
                <span className="ml-2 text-[13px] font-normal text-muted-foreground">
                  {formatRemaining(etaFromProgress(batchStartedAtRef.current ?? undefined, batchProgress))} · {Math.round(batchProgress)}%
                </span>
              </p>
              <div
                className="mt-2 h-1.5 w-72 max-w-full overflow-hidden rounded-full bg-secondary"
                role="progressbar"
                aria-label="Folder progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(batchProgress)}
              >
                <div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${Math.min(100, batchProgress)}%` }} />
              </div>
            </>
          ) : finishedRun ? (
            <p className="text-[15px] font-medium tabular-nums">
              <CircleCheck className="mr-1.5 inline size-4 -translate-y-px text-success" aria-hidden />
              {doneCount > 0
                ? `${formatBytes(savedBytes)} saved across ${doneCount} ${doneCount === 1 ? "video" : "videos"}`
                : "No smaller copies to save"}
              {largerRows.length > 0 ? (
                <span className="ml-2 text-[13px] font-normal text-muted-foreground">
                  · {largerRows.length} kept as-is
                </span>
              ) : null}
            </p>
          ) : (
            <p className="text-[15px] font-medium tabular-nums">
              {selectedRows.length} selected
              {queueCount > 0 && estSaved > 0 ? ` · Estimated savings of ${formatSizeRange(estSaved * 0.8, estSaved * 1.2)}` : ""}
            </p>
          )}
          <p className="mt-1 flex min-w-0 items-center gap-1.5 text-[13px] text-muted-foreground">
            <Folder className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate" data-selectable>
              {outputRoot
                ? `Saved in ${outputRoot.split(/[\\/]/).slice(-2).join("/")}/`
                : `Copies go in ${pickedDir ? `${folderName}/` : "a "}pixel-pressed-<date>/ — originals stay untouched`}
            </span>
          </p>
          {error ? <p className="mt-1 text-xs text-destructive" role="alert">{error}</p> : null}
        </div>

        <div className="flex items-center gap-2">
          {working ? (
            <Button variant="secondary" size="lg" onClick={cancelAll}>
              Stop
            </Button>
          ) : (
            <>
              {outputRoot ? (
                <Button variant={finishedRun ? "default" : "secondary"} size="lg" onClick={revealOutput}>
                  Show in Finder
                </Button>
              ) : null}
              {!finishedRun ? (
                <Button size="lg" className="min-w-48" onClick={() => void optimizeAll()} disabled={queueCount === 0 || checkUp === "running"}>
                  {checkUp === "running" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                  {queueCount === 0 ? "Nothing selected" : `Compress ${queueCount} ${queueCount === 1 ? "video" : "videos"}`}
                </Button>
              ) : null}
            </>
          )}
        </div>
      </div>

      {showModelModal ? (
        <ModelRequiredModal
          intent={optimizeIntent}
          onModelReady={() => {
            setShowModelModal(false);
            bestEffortRef.current = false;
            const action = pendingModelActionRef.current;
            pendingModelActionRef.current = null;
            action?.();
          }}
          onBestEffort={() => {
            setShowModelModal(false);
            bestEffortRef.current = true;
            const action = pendingModelActionRef.current;
            pendingModelActionRef.current = null;
            action?.();
          }}
          onCancel={() => setShowModelModal(false)}
        />
      ) : null}

      {configIndex !== null && candidates[configIndex] ? (() => {
        const candidate = candidates[configIndex]!;
        const { recipe: fileRecipe, sources: fileSources } = configFor(configIndex);
        return (
          <div role="dialog" aria-modal="true" aria-label={`Settings for ${candidate.name}`} className="fixed inset-0 z-50 flex items-center justify-center">
            <button aria-label="Close" className="absolute inset-0 cursor-default bg-black/60" onClick={() => setConfigIndex(null)} />
            <div className="relative mx-4 flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-press-paper-edge bg-popover shadow-2xl">
              <div className="flex items-start justify-between gap-3 border-b border-border/60 px-5 py-4">
                <div className="min-w-0">
                  <p className="text-sm font-semibold tracking-tight">Settings for this video</p>
                  <p className="mt-0.5 truncate text-[12px] text-muted-foreground" title={candidate.filePath}>{candidate.filePath}</p>
                  {candidate.metadata ? (
                    <p className="mt-1 text-[11px] tabular-nums text-muted-foreground">
                      {candidate.metadata.width}×{candidate.metadata.height} · {candidate.metadata.duration.toFixed(1)}s · {candidate.metadata.videoCodec}{candidate.metadata.hasAudio ? " · audio" : ""} · {formatBytes(candidate.size)}
                    </p>
                  ) : null}
                </div>
                <button type="button" onClick={() => setConfigIndex(null)} aria-label="Close" className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
                  <X className="size-4" aria-hidden />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto px-5 py-3">
                {llmStatus.status === "ready" && optimizeIntent.trim() ? (
                  <p className="mb-2 flex items-start gap-1.5 rounded-md bg-info/10 px-3 py-2 text-[11px] text-info">
                    <Zap className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    <span><span className="font-medium">Folder goal:</span> {optimizeIntent}</span>
                  </p>
                ) : null}
                <PlanReview
                  recipe={fileRecipe}
                  sources={fileSources}
                  advancedMode={advancedMode}
                  onAdvancedModeChange={setAdvancedMode}
                  onRecipeChange={(next, changed) => {
                    setCandidates((prev) =>
                      prev.map((c, i) =>
                        i === configIndex
                          ? { ...c, config: { ...next }, configSources: { ...fileSources, [changed]: "you" } }
                          : c,
                      ),
                    );
                  }}
                  userPresets={userPresets}
                  onApplyPreset={(preset) => applyFileConfig(configIndex, applyPreset(preset).recipe, { ...fileSources, targetCodec: "preset", crf: "preset", audioHandling: "preset", subtitleHandling: "preset", outputContainer: "preset", stripMetadata: "preset", faststart: "preset", trimStart: "preset", trimEnd: "preset", targetScale: "preset", twoPass: "preset", preserveKeyframes: "preset" }, false)}
                  onDeletePreset={deletePreset}
                  onSavePreset={(name) => { void savePreset(name, fileRecipe); }}
                  metadata={candidate.metadata ?? null}
                  intentNotes={[]}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-5 py-3">
                <Button variant="ghost" size="sm" onClick={() => clearFileConfig(configIndex)} disabled={!candidate.config}>
                  Reset to folder plan
                </Button>
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" size="sm" onClick={() => applyFileConfig(configIndex, fileRecipe, fileSources, true)}>
                    <CheckCheck className="size-3.5" aria-hidden />
                    Apply to all {candidates.length}
                  </Button>
                  <Button size="sm" onClick={() => setConfigIndex(null)}>
                    Done
                  </Button>
                </div>
              </div>
            </div>
          </div>
        );
      })() : null}
    </section>
  );
}

function RowStatus({ candidate, selected, reading }: { candidate: OptimizeCandidate; selected: boolean; reading: boolean }) {
  switch (candidate.status) {
    case "encoding":
      return (
        <div className="min-w-0 flex-1">
          <div
            className="h-1.5 overflow-hidden rounded-full bg-secondary"
            role="progressbar"
            aria-label={`Compressing ${candidate.name}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(candidate.progress ?? 0)}
          >
            <div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${Math.min(100, candidate.progress ?? 0)}%` }} />
          </div>
          <p className="mt-1 text-[11px] tabular-nums text-muted-foreground">
            {Math.round(candidate.progress ?? 0)}% · {formatRemaining(etaFromProgress(candidate.encodeStartedAt, candidate.progress))}
          </p>
        </div>
      );
    case "done": {
      const pct = candidate.size > 0 && candidate.outputBytes !== undefined
        ? Math.round((1 - candidate.outputBytes / candidate.size) * 100)
        : null;
      return (
        <span className="inline-flex items-center gap-1.5 text-success">
          <CircleCheck className="size-4" aria-hidden />
          {pct !== null && pct > 0 ? `${pct}% smaller` : "Done"}
        </span>
      );
    }
    case "failed":
      return (
        <span className="truncate text-destructive" title={candidate.error}>
          Failed — will retry
        </span>
      );
    case "skipped":
      return <span className="text-muted-foreground">Stopped</span>;
    case "larger":
      return (
        <span
          className="inline-flex items-center gap-1.5 text-warning"
          title="The copy was heading to be bigger than the original, so it was stopped and deleted."
        >
          <AlertTriangle className="size-4" aria-hidden />
          Kept original
        </span>
      );
    default:
      if (!selected && candidate.autoSkipped) {
        return <span className="text-muted-foreground" title="A new copy would likely be bigger than this file">Already compact</span>;
      }
      return <span className="text-muted-foreground">{selected ? (candidate.metadata || !reading ? "Ready" : "Reading…") : "Skip"}</span>;
  }
}

function GrowthNotice({ title, body, actions }: { title: string; body: string; actions: ReactNode }) {
  return (
    <div role="status" className="mx-8 mb-4 flex flex-wrap items-start gap-3 rounded-lg border border-warning/30 bg-warning/10 px-4 py-3">
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-foreground">{title}</p>
        <p className="mt-0.5 text-[13px] text-muted-foreground">{body}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1">{actions}</div>
    </div>
  );
}

/** "MOV · 1080p" from the extension and the probed short side. */
function formatLabel(candidate: OptimizeCandidate): string {
  const ext = (candidate.name.split(".").pop() ?? "").toUpperCase();
  const m = candidate.metadata;
  if (!m || !m.width || !m.height) return ext;
  const short = Math.min(m.width, m.height);
  const res = short >= 2160 ? "4K" : short >= 1440 ? "1440p" : `${short}p`;
  return `${ext} · ${res}`;
}

function ensurePixelPressedRoot(dir: string | null, current: string | null): string {
  if (current) return current;
  const base = dir ?? ".";
  const sep = base.includes(String.fromCharCode(92)) ? String.fromCharCode(92) : "/";
  const trimmed = base.replace(/[\\/]+$/, "");
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const ts = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `${trimmed}${sep}pixel-pressed-${ts}`;
}

function joinRelative(root: string, relPath: string, fileName: string): string {
  const sep = root.includes(String.fromCharCode(92)) ? String.fromCharCode(92) : "/";
  const rel = relPath.replace(/[\\/]+/g, sep);
  const dir = rel.includes(sep) ? rel.slice(0, rel.lastIndexOf(sep)) : "";
  return dir ? `${root}${sep}${dir}${sep}${fileName}` : `${root}${sep}${fileName}`;
}
