import type { TargetCodec, VideoMetadata } from "@/types/media";

/**
 * Predicts whether re-encoding a video will make it bigger.
 *
 * Downloaded videos (streaming sites, messaging apps) are often already
 * compressed hard, sometimes with a newer codec than the one we encode to.
 * Re-encoding those at a normal quality setting spends more bits than the
 * source did. We compare the source's video bitrate with the bitrate the
 * target codec typically needs at the chosen CRF for the same pixels per
 * second; when the target needs as much or more, the copy will likely grow.
 *
 * The encoder has a hard guard as well (the copy is stopped and deleted once
 * it is on track to exceed the original), so this only needs to be a good
 * first guess, not exact.
 */

/**
 * Typical bits per pixel at CRF 23 for 1080p content with moderate motion.
 * H.265 measured at ~0.73x H.264's bitrate for the same CRF on an AV1 source
 * (x265 and x264 CRF scales are not equivalent).
 */
const BPP_AT_CRF23: Record<TargetCodec, number> = {
  h264: 0.05,
  h265: 0.036,
  vp9: 0.033,
  av1: 0.025,
};

/** When the source codec is newer than the target, flag copies saving under 10%. */
const NEWER_CODEC_THRESHOLD = 0.9;

/** Bitrate halves roughly every 6 CRF steps for x264/x265/libvpx. */
const CRF_HALVING_STEPS = 6;

const CODEC_LABELS: Record<string, string> = {
  av1: "AV1",
  hevc: "HEVC",
  h265: "HEVC",
  vp9: "VP9",
  h264: "H.264",
  avc: "H.264",
};

/** How many times more efficient each source codec is than H.264. */
const CODEC_EFFICIENCY: Record<string, number> = {
  av1: 2,
  hevc: 1.6,
  h265: 1.6,
  vp9: 1.5,
  h264: 1,
  avc: 1,
};

const TARGET_EFFICIENCY: Record<TargetCodec, number> = {
  h264: 1,
  h265: 1.6,
  vp9: 1.5,
  av1: 2,
};

export interface GrowthPrediction {
  /** True when the copy will likely be the same size or bigger. */
  likely: boolean;
  /** Source video bitrate in bits/s (0 when unknown). */
  sourceBps: number;
  /** Bitrate the target codec typically needs at this CRF, in bits/s. */
  expectedBps: number;
  /** Human-readable source codec (e.g. "AV1") when it is newer than the target. */
  newerSourceCodec?: string;
}

/** Bitrate the target codec typically needs at `crf` for the given frame size and rate. */
export function expectedVideoBps(
  codec: TargetCodec,
  crf: number,
  width: number,
  height: number,
  fps: number,
): number {
  const bpp = BPP_AT_CRF23[codec] * Math.pow(0.5, (crf - 23) / CRF_HALVING_STEPS);
  return bpp * width * height * fps;
}

export function predictGrowth(
  metadata: Pick<VideoMetadata, "bitrate" | "audioBitrate" | "width" | "height" | "fps" | "videoCodec">,
  codec: TargetCodec,
  crf: number,
  targetScale?: { width?: number | undefined; height?: number | undefined } | undefined,
): GrowthPrediction {
  const { width, height, fps } = metadata;
  // Audio is copied as-is in the common case, so compare video only. When the
  // container doesn't report per-stream bitrates the total is used, which
  // overstates the source and errs towards "will shrink".
  const sourceBps = Math.max(0, (metadata.bitrate || 0) - (metadata.audioBitrate || 0));
  const sourceKey = (metadata.videoCodec || "").toLowerCase();
  const newer =
    (CODEC_EFFICIENCY[sourceKey] ?? 1) > TARGET_EFFICIENCY[codec] ? CODEC_LABELS[sourceKey] : undefined;

  if (!sourceBps || !width || !height || !fps) {
    return { likely: false, sourceBps, expectedBps: 0, ...(newer ? { newerSourceCodec: newer } : {}) };
  }

  let outW = width;
  let outH = height;
  if (targetScale?.width && targetScale?.height) {
    outW = targetScale.width;
    outH = targetScale.height;
  } else if (targetScale?.height) {
    outH = targetScale.height;
    outW = (width / height) * targetScale.height;
  } else if (targetScale?.width) {
    outW = targetScale.width;
    outH = (height / width) * targetScale.width;
  }

  const expectedBps = expectedVideoBps(codec, crf, outW, outH, fps);
  // Moving to an older codec costs a generation of quality; a saving of a few
  // percent is not worth that, so call it "will grow" a little earlier.
  const threshold = newer ? NEWER_CODEC_THRESHOLD : 1;
  return {
    likely: expectedBps >= sourceBps * threshold,
    sourceBps,
    expectedBps,
    ...(newer ? { newerSourceCodec: newer } : {}),
  };
}

/** One-line reason shown next to a video that will likely grow. */
export function growthReason(prediction: GrowthPrediction): string {
  return prediction.newerSourceCodec
    ? `Already compressed with ${prediction.newerSourceCodec}; a new copy would likely be bigger.`
    : "Already compressed at a low bitrate; a new copy would likely be bigger.";
}

/**
 * Bitrate-based size estimate for a copy predicted to grow. The usual
 * estimate scales the source size by CRF, which assumes a lightly compressed
 * source and is far too optimistic here.
 */
export function expectedOutputBytes(
  prediction: GrowthPrediction,
  durationSeconds: number,
  audioBps = 0,
): number {
  if (!prediction.expectedBps || !durationSeconds) return 0;
  return Math.round(((prediction.expectedBps + audioBps) * durationSeconds) / 8);
}
