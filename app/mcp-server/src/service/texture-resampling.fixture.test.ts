import path from "node:path";

import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { classifyTextureResampling } from "@figdiff/shared";

const FIXTURE_ROOT = path.resolve(import.meta.dirname, "../../../../verification/fixture");

const loadPixels = async (file: string): Promise<Uint8ClampedArray> => {
  const { data } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
};

describe("classifyTextureResampling fixture regression", () => {
  it("pair-23 のボタン文字色置換を写真リサンプル差へ混ぜない", async () => {
    // 文字 AA は局所だけ見ると多色に見えるが、色は bg→fg 軸の中間色の
    // 再利用で写真の連続階調ではない。緑 #2D8F5E→#3BA776 の実害を
    // texture proof で消さない (designdiff#376)。
    const pairRoot = path.join(FIXTURE_ROOT, "pair-23-hm-gate1-9799-4024");
    const design = await loadPixels(path.join(pairRoot, "figma-export.png"));
    const screenshot = await loadPixels(path.join(pairRoot, "impl-correct.png"));

    expect(
      classifyTextureResampling(design, screenshot, 390, 692, { x: 171, y: 487, w: 34, h: 13 }),
    ).toBeUndefined();
  });
});
