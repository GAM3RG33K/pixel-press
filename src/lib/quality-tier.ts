import type { PlannedVariant } from "@/lib/workflow";
import { estimateSizeBytes } from "@/lib/workflow";

/** Plain-language quality choice shown above the recipe details. */
export type QualityTier = "smaller" | "balanced" | "sharper";

export const QUALITY_TIERS: { id: QualityTier; label: string; hint: string }[] = [
  { id: "smaller", label: "Smaller", hint: "Smallest file, some softness" },
  { id: "balanced", label: "Balanced", hint: "Recommended for most videos" },
  { id: "sharper", label: "Sharper", hint: "Closer to the original, bigger file" },
];

/** CRF shift per tier. Higher CRF = smaller file. */
const TIER_OFFSET: Record<QualityTier, number> = { smaller: 4, balanced: 0, sharper: -4 };

function crfRange(codec: PlannedVariant["codec"]): [number, number] {
  return codec === "vp9" || codec === "av1" ? [0, 63] : [0, 51];
}

/**
 * Shifts every planned variant's CRF by the tier offset and refreshes its size
 * estimate. Balanced returns the plan unchanged.
 */
export function applyQualityTier(
  variants: PlannedVariant[],
  tier: QualityTier,
  sourceBytes: number,
): PlannedVariant[] {
  const offset = TIER_OFFSET[tier];
  if (offset === 0) return variants;
  return variants.map((variant) => {
    const [min, max] = crfRange(variant.codec);
    const crf = Math.min(max, Math.max(min, variant.crf + offset));
    return {
      ...variant,
      crf,
      estimatedSizeBytes: estimateSizeBytes(sourceBytes, crf, variant.codec),
      ffmpegFlags: variant.ffmpegFlags.map((flag, index, all) =>
        all[index - 1] === "-crf" ? String(crf) : flag,
      ),
    };
  });
}

/** Shift one CRF by the tier offset, clamped to the codec's range. */
export function shiftCrf(crf: number, codec: PlannedVariant["codec"], tier: QualityTier): number {
  const [min, max] = crfRange(codec);
  return Math.min(max, Math.max(min, crf + TIER_OFFSET[tier]));
}
