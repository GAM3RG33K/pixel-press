import { describe, expect, it } from "vitest";

import { applyQualityTier, shiftCrf } from "@/lib/quality-tier";
import type { PlannedVariant } from "@/lib/workflow";

const variant = (over: Partial<PlannedVariant> = {}): PlannedVariant => ({
  label: "Universal MP4 (H.264)",
  container: "mp4",
  codec: "h264",
  requestedCodec: "h264",
  crf: 26,
  stripAudio: false,
  twoPass: false,
  estimatedSizeBytes: 1,
  ffmpegFlags: ["-c:v", "libx264", "-crf", "26"],
  ...over,
});

describe("applyQualityTier", () => {
  it("leaves the plan untouched for balanced", () => {
    const input = [variant()];
    expect(applyQualityTier(input, "balanced", 1000)).toBe(input);
  });

  it("raises CRF and shrinks the estimate for smaller", () => {
    const [out] = applyQualityTier([variant()], "smaller", 100_000_000);
    expect(out?.crf).toBe(30);
    expect(out?.ffmpegFlags).toEqual(["-c:v", "libx264", "-crf", "30"]);
    const [balanced] = applyQualityTier([variant()], "sharper", 100_000_000);
    expect(balanced!.estimatedSizeBytes).toBeGreaterThan(out!.estimatedSizeBytes);
  });

  it("clamps CRF to the codec range", () => {
    const [low] = applyQualityTier([variant({ crf: 2 })], "sharper", 1000);
    expect(low?.crf).toBe(0);
    const [vp9] = applyQualityTier([variant({ codec: "vp9", crf: 61 })], "smaller", 1000);
    expect(vp9?.crf).toBe(63);
    const [h264] = applyQualityTier([variant({ crf: 50 })], "smaller", 1000);
    expect(h264?.crf).toBe(51);
  });
});

describe("shiftCrf", () => {
  it("applies the tier offset with codec clamps", () => {
    expect(shiftCrf(26, "h264", "balanced")).toBe(26);
    expect(shiftCrf(26, "h264", "smaller")).toBe(30);
    expect(shiftCrf(26, "h264", "sharper")).toBe(22);
    expect(shiftCrf(49, "h264", "smaller")).toBe(51);
    expect(shiftCrf(61, "vp9", "smaller")).toBe(63);
  });
});
