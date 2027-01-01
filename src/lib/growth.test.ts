import { describe, expect, it } from "vitest";
import { expectedOutputBytes, growthReason, predictGrowth } from "./growth";

// Measured: an AV1 1920x818 25fps episode at ~823 kb/s total (opus audio, no
// per-stream bitrate in WebM) grew from 191 MB to 276 MB as H.264 CRF 28.
const av1Episode = {
  bitrate: 822_882,
  width: 1920,
  height: 818,
  fps: 25,
  videoCodec: "av1",
};

describe("predictGrowth", () => {
  it("flags a low-bitrate AV1 source re-encoded to H.264", () => {
    const p = predictGrowth(av1Episode, "h264", 28);
    expect(p.likely).toBe(true);
    expect(p.newerSourceCodec).toBe("AV1");
    expect(growthReason(p)).toMatch(/AV1/);
  });

  it("does not flag a typical phone recording", () => {
    const phone = { bitrate: 17_000_000, audioBitrate: 192_000, width: 1920, height: 1080, fps: 30, videoCodec: "h264" };
    expect(predictGrowth(phone, "h264", 26).likely).toBe(false);
    expect(predictGrowth(phone, "h264", 22).likely).toBe(false);
  });

  it("downscaling can turn a growing copy into a shrinking one", () => {
    expect(predictGrowth(av1Episode, "h264", 28, { height: 540 }).likely).toBe(false);
  });

  it("stays quiet when the bitrate or frame rate is unknown", () => {
    expect(predictGrowth({ ...av1Episode, bitrate: 0 }, "h264", 28).likely).toBe(false);
    expect(predictGrowth({ ...av1Episode, fps: 0 }, "h264", 28).likely).toBe(false);
  });

  it("only calls the source codec newer when it beats the target", () => {
    expect(predictGrowth(av1Episode, "h264", 28).newerSourceCodec).toBe("AV1");
    expect(predictGrowth({ ...av1Episode, videoCodec: "h264" }, "h265", 28).newerSourceCodec).toBeUndefined();
    expect(growthReason(predictGrowth({ ...av1Episode, videoCodec: "h264" }, "h264", 18))).toMatch(/low bitrate/);
  });
});

describe("expectedOutputBytes", () => {
  it("lands near the measured size of the grown episode", () => {
    const p = predictGrowth(av1Episode, "h264", 28);
    // Measured output: 276 MB, of which ~27 MB is the copied Opus track.
    const bytes = expectedOutputBytes(p, 1861, 114_000);
    expect(bytes).toBeGreaterThan(250_000_000);
    expect(bytes).toBeLessThan(310_000_000);
  });
});
