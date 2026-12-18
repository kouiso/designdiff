import path from "node:path";

import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { classifyTextReflow, correctCaptureShiftPixels, detectCaptureShift } from "@figdiff/shared";

const FIXTURE_ROOT = path.resolve(import.meta.dirname, "../../../../verification/fixture");

const loadPixels = async (file: string): Promise<Uint8ClampedArray> => {
  const { data } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
};

describe("classifyTextReflow fixture regression", () => {
  it("pair-22 の片側キャレット断片を同色枠線のある入力欄で証明する", async () => {
    // キャレットと入力枠が同じ緑でも、枠線まで外すと文字本体の検分が
    // 壊れる。縦方向を行へ留めた窓で、進行量差だけを扱う (designdiff#376)。
    const pairRoot = path.join(FIXTURE_ROOT, "pair-22-hm-gate1-9776-6584");
    const design = await loadPixels(path.join(pairRoot, "figma-export.png"));
    const originalScreenshot = await loadPixels(path.join(pairRoot, "impl-correct.png"));
    const captureShift = detectCaptureShift(design, originalScreenshot, 390, 692);
    expect(captureShift).toBeDefined();
    const corrected = correctCaptureShiftPixels(originalScreenshot, 390, 692, captureShift);
    expect(corrected).toBeDefined();
    if (!corrected) return;

    expect(
      classifyTextReflow(
        design,
        corrected.pixels,
        390,
        692,
        { x: 209, y: 132, w: 4, h: 5 },
        corrected.vacuumMask,
      ),
    ).toMatchObject({ classification: "text-block-reflow" });
  });

  it("pair-19 の移動した緑アイコン片を文字折返しと誤認しない", async () => {
    // この bbox は文字ではなく、進行量差に連れて動いた緑アイコン本体。
    // 文字の不変量で証明した形にするとアイコン移動まで折返しへ吸収するため、
    // reflow ではなく成分形状証明へ回ることを固定する (designdiff#376)。
    const pairRoot = path.join(FIXTURE_ROOT, "pair-19-hm-gate1-9863-5441");
    const design = await loadPixels(path.join(pairRoot, "figma-export.png"));
    const originalScreenshot = await loadPixels(path.join(pairRoot, "impl-correct.png"));
    const captureShift = detectCaptureShift(design, originalScreenshot, 390, 692);
    expect(captureShift).toBeDefined();
    const corrected = correctCaptureShiftPixels(originalScreenshot, 390, 692, captureShift);
    expect(corrected).toBeDefined();
    if (!corrected) return;

    expect(
      classifyTextReflow(
        design,
        corrected.pixels,
        390,
        692,
        { x: 218, y: 64, w: 8, h: 8 },
        corrected.vacuumMask,
      ),
    ).toBeUndefined();
  });
});
