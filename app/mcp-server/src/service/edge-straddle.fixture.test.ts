import path from "node:path";

import sharp from "sharp";
import { describe, expect, it } from "vitest";

import {
  classifyEdgeStraddle,
  correctCaptureShiftPixels,
  detectCaptureShift,
} from "@figdiff/shared";

const FIXTURE_ROOT = path.resolve(import.meta.dirname, "../../../../verification/fixture");

const loadPixels = async (file: string): Promise<Uint8ClampedArray> => {
  const { data } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
};

describe("classifyEdgeStraddle fixture regression", () => {
  it("pair-15 の滑らかな斜線縁は 1px 平行移動でも強縁近傍として証明する", async () => {
    // 斜めに濃度が変わる写真系の縁では、中央差分の強縁位置が色の芯へ
    // 入らない。±2px では平行移動後の内部画素が近傍から外れ、実在する
    // 1px ドリフト対照まで色トークン差へ落ちる (designdiff#376)。
    const pairRoot = path.join(FIXTURE_ROOT, "pair-15-hm-gate1-9804-4369");
    const design = await loadPixels(path.join(pairRoot, "figma-export.png"));
    const originalScreenshot = await loadPixels(path.join(pairRoot, "impl-drift-1px.png"));
    const captureShift = detectCaptureShift(design, originalScreenshot, 390, 692);
    expect(captureShift).toBeDefined();
    const corrected = correctCaptureShiftPixels(originalScreenshot, 390, 692, captureShift);
    expect(corrected).toBeDefined();
    if (!corrected) return;

    expect(
      classifyEdgeStraddle(
        design,
        corrected.pixels,
        390,
        692,
        { x: 219, y: 289, w: 1, h: 11 },
        corrected.vacuumMask,
      ),
    ).toMatchObject({ classification: "edge-straddle-rasterization" });
  });
});
