import { describe, expect, it } from "vitest";
import type { VideoMetadata } from "../types/media";
import { evaluateRules } from "./compress-video-rules";

const meta = (overrides: Partial<VideoMetadata> = {}): VideoMetadata => ({
  id: "m",
  fileName: "episode.webm",
  fileSize: 191_425_820,
  duration: 1861,
  container: "matroska,webm",
  videoCodec: "av1",
  width: 1920,
  height: 818,
  fps: 25,
  bitrate: 822_882,
  pixelFormat: "yuv420p",
  hasAudio: true,
  ...overrides,
});

describe("source codec rule", () => {
  it("picks H.265 instead of H.264 for an AV1 source, keeping the size rule's CRF", () => {
    const plan = evaluateRules(meta());
    expect(plan.targetCodec).toBe("h265");
    expect(plan.crf).toBe(28);
    expect(plan.ruleSource).toMatch(/AV1 source -> H\.265/);
  });

  it("does the same for HEVC sources", () => {
    expect(evaluateRules(meta({ videoCodec: "hevc" })).targetCodec).toBe("h265");
  });

  it("leaves H.264 sources on H.264", () => {
    const plan = evaluateRules(meta({ videoCodec: "h264" }));
    expect(plan.targetCodec).toBe("h264");
    expect(plan.ruleSource).not.toMatch(/H\.265/);
  });

  it("keeps H.264 when the intent asks for it or for compatibility", () => {
    expect(evaluateRules(meta(), "make this universally compatible, h264 mp4").targetCodec).toBe("h264");
    expect(evaluateRules(meta(), "plays everywhere, compatible").targetCodec).toBe("h264");
  });
});
