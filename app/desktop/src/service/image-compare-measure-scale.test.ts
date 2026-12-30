import { describe, expect, it, vi } from "vitest";

import { buildDesktopDiffAnalysis } from "@/service/diff-report";

import { compareImages } from "./image-compare";

vi.mock("@/util/canvas-image", () => {
  const makeImageData = (w: number, h: number) => {
    const data = new Uint8ClampedArray(w * h * 4);
    return { data, width: w, height: h, colorSpace: "srgb" };
  };
  const mockImg = { naturalWidth: 10, naturalHeight: 10 };
  return {
    loadImageElement: vi.fn().mockResolvedValue(mockImg),
    imageElementToData: vi.fn().mockReturnValue(makeImageData(10, 10)),
    cropImageSource: vi.fn().mockReturnValue(makeImageData(10, 10)),
    resizeImageData: vi.fn().mockReturnValue(makeImageData(10, 10)),
    resizeImageDataContainTop: vi.fn().mockReturnValue(makeImageData(10, 10)),
    imageDataToCanvas: vi
      .fn()
      .mockReturnValue({ toDataURL: () => "data:image/png;base64,mockBase64" }),
    imageDataToBase64: vi.fn().mockReturnValue("mockBase64"),
  };
});

vi.mock("@/service/diff-report", () => ({
  buildDesktopDiffAnalysis: vi.fn().mockReturnValue({
    report: {
      alignment: {
        translation: { x: 0, y: 0 },
        scale: { x: 1, y: 1 },
        rotation: 0,
        confidence: 1,
        residual: 0,
      },
      regionScores: [],
      issues: [],
      aggregateVerdict: "pass",
      rationale: "ok",
    },
    targetRegion: null,
  }),
}));

describe("compareImages measureScale", () => {
  it("passes the scale measurement option to the desktop report", async () => {
    await compareImages({ designImage: "abc", screenshotImage: "def", measureScale: false });

    expect(buildDesktopDiffAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({ measureScale: false }),
    );
  });
});

describe("compareImages threshold", () => {
  it("比較に使ったしきい値を結果に残す", async () => {
    const result = await compareImages({
      designImage: "abc",
      screenshotImage: "def",
      threshold: 0.35,
    });

    expect(result.threshold).toBe(0.35);
  });
});
