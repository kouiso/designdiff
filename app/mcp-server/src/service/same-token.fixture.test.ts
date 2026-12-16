import path from "node:path";

import sharp from "sharp";
import { describe, expect, it } from "vitest";

import {
  classifySameTokenRasterization,
  computeHausdorff,
  correctCaptureShiftPixels,
  detectCaptureShift,
} from "@figdiff/shared";

const FIXTURE_ROOT = path.resolve(import.meta.dirname, "../../../../verification/fixture");
const WIDTH = 390;
const HEIGHT = 692;

const loadPixels = async (file: string): Promise<Uint8ClampedArray> => {
  const { data } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
};

const loadCorrectedPair = async (
  pair: string,
): Promise<{
  design: Uint8ClampedArray;
  screenshot: Uint8ClampedArray;
  ignoreMask?: Uint8Array;
}> => {
  const pairRoot = path.join(FIXTURE_ROOT, pair);
  const design = await loadPixels(path.join(pairRoot, "figma-export.png"));
  const originalScreenshot = await loadPixels(path.join(pairRoot, "impl-correct.png"));
  const captureShift = detectCaptureShift(design, originalScreenshot, WIDTH, HEIGHT);
  const corrected = captureShift
    ? correctCaptureShiftPixels(originalScreenshot, WIDTH, HEIGHT, captureShift)
    : undefined;
  return {
    design,
    screenshot: corrected?.pixels ?? originalScreenshot,
    ignoreMask: corrected?.vacuumMask,
  };
};

describe("classifySameTokenRasterization multi-token fixture regression", () => {
  it("pair-11 の緑アイコンと白いチェックが局所移動しても同一描画と証明する", async () => {
    // トースト内では文字列の進行量差に合わせてアイコンが数px動く。
    // 緑丸と白いチェックを一つの bg→fg 軸へ押し込むと色が壊れるが、
    // 色族ごとの形状と被覆は保存されている (designdiff#376)。
    const { design, screenshot, ignoreMask } = await loadCorrectedPair(
      "pair-11-hm-gate1-9776-6456",
    );
    const bbox = { x: 130, y: 505, w: 8, h: 16 };
    const shape = computeHausdorff(design, screenshot, WIDTH, HEIGHT, bbox, ignoreMask);

    expect(
      classifySameTokenRasterization(
        design,
        screenshot,
        WIDTH,
        HEIGHT,
        bbox,
        shape,
        ignoreMask,
        true,
      ),
    ).toMatchObject({ classification: "same-token-rasterization" });
  });

  it("pair-23 の警告アイコン断片を色族ごとの被覆差として証明する", async () => {
    // 小さな断片だけではトポロジが壊れて見えるが、周囲を含めると
    // 黄円・三角形・白背景の色族が同じ形状へ残る (designdiff#376)。
    const { design, screenshot, ignoreMask } = await loadCorrectedPair(
      "pair-23-hm-gate1-9799-4024",
    );
    const bbox = { x: 77, y: 438, w: 18, h: 5 };
    const shape = computeHausdorff(design, screenshot, WIDTH, HEIGHT, bbox, ignoreMask);

    expect(
      classifySameTokenRasterization(
        design,
        screenshot,
        WIDTH,
        HEIGHT,
        bbox,
        shape,
        ignoreMask,
        true,
      ),
    ).toMatchObject({ classification: "same-token-rasterization" });
  });
  it("pair-11 の色族証明は第三者色の差分を同じ窓で通さない", async () => {
    // multi-token proof が検分できるのは宣言した色族と背景が作る色域だけ。
    // 緑丸/白チェックの形が合っていても、そばへ足した赤い実トークン差まで
    // 同じ証明で消すと実害を見逃す (designdiff#376)。
    const { design, screenshot, ignoreMask } = await loadCorrectedPair(
      "pair-11-hm-gate1-9776-6456",
    );
    const mutated = Uint8ClampedArray.from(screenshot);
    for (let y = 530; y < 533; y++) {
      for (let x = 150; x < 153; x++) {
        const offset = (y * WIDTH + x) * 4;
        mutated[offset] = 220;
        mutated[offset + 1] = 20;
        mutated[offset + 2] = 20;
      }
    }
    const bbox = { x: 130, y: 505, w: 8, h: 16 };
    const shape = computeHausdorff(design, mutated, WIDTH, HEIGHT, bbox, ignoreMask);

    expect(
      classifySameTokenRasterization(design, mutated, WIDTH, HEIGHT, bbox, shape, ignoreMask, true)
        ?.multiToken,
    ).toBeUndefined();
  });

  it("pair-19 の細い選択アイコンは低コントラストでも同一被覆と証明する", async () => {
    // Figma 側の細ストロークは AA で白背景との差が 64ch 未満まで薄まり、
    // 中心画素の色名だけでは実装側の強い芯と同じ色族かを判定できない。
    // 低コントラスト側だけを欠落と見なさず、足跡と形状の対応で検分する
    // (designdiff#376)。
    const { design, screenshot, ignoreMask } = await loadCorrectedPair(
      "pair-19-hm-gate1-9863-5441",
    );
    const bbox = { x: 48, y: 367, w: 8, h: 14 };
    const shape = computeHausdorff(design, screenshot, WIDTH, HEIGHT, bbox, ignoreMask);

    expect(
      classifySameTokenRasterization(
        design,
        screenshot,
        WIDTH,
        HEIGHT,
        bbox,
        shape,
        ignoreMask,
        true,
      ),
    ).toMatchObject({ classification: "same-token-rasterization" });
  });
  it("pair-19 の全幅区切り線は細線の明暗差と段ずれを同一被覆と証明する", async () => {
    // 0.5px 級の区切り線は片側で 1px の強い線、もう片側で 2 行へ
    // 薄く分散する。行またぎの reflow で位置がずれても、全幅に同じ
    // トーンの落ち込みがあることを線種として証明する (designdiff#376)。
    const { design, screenshot, ignoreMask } = await loadCorrectedPair(
      "pair-19-hm-gate1-9863-5441",
    );
    const bbox = { x: 0, y: 99, w: 390, h: 1 };
    const shape = computeHausdorff(design, screenshot, WIDTH, HEIGHT, bbox, ignoreMask);

    expect(
      classifySameTokenRasterization(
        design,
        screenshot,
        WIDTH,
        HEIGHT,
        bbox,
        shape,
        ignoreMask,
        true,
      ),
    ).toMatchObject({ classification: "same-token-rasterization" });
  });

  it("pair-08 の丸アイコン縁は白い入力欄と薄緑ページの混在窓でも証明する", async () => {
    // 白い pill と薄緑のページ背景が同じ窓へ入ると、最明部を背景にした
    // 輝度差だけではページ全体が薄いインクへ連なる。支配背景を基準に
    // 復元しないと丸アイコンが背景へ飲まれ、縁の被覆差を欠落と誤認する
    // (designdiff#376)。
    const { design, screenshot, ignoreMask } = await loadCorrectedPair(
      "pair-08-hm-gate1-9721-6204",
    );
    const bbox = { x: 333, y: 558, w: 4, h: 5 };
    const shape = computeHausdorff(design, screenshot, WIDTH, HEIGHT, bbox, ignoreMask);

    expect(
      classifySameTokenRasterization(
        design,
        screenshot,
        WIDTH,
        HEIGHT,
        bbox,
        shape,
        ignoreMask,
        true,
      ),
    ).toMatchObject({ classification: "same-token-rasterization" });
  });
  it.each([
    [{ x: 218, y: 64, w: 8, h: 8 }, "進行量差で移動した緑アイコン"],
    [{ x: 47, y: 138, w: 7, h: 6 }, "孤立アイコンの tint 被覆差"],
  ])("pair-19 の%sは成分形状の往復一致を証明する", async (bbox) => {
    // 差分クラスタはグリフやアイコンの縁で細く割れる。窓全体の色数で
    // 弾くと unrelated な隣接要素に阻まれるため、差分へ触れるインク
    // 連結成分どうしの形状一致で検分する (designdiff#376)。
    const { design, screenshot, ignoreMask } = await loadCorrectedPair(
      "pair-19-hm-gate1-9863-5441",
    );
    const shape = computeHausdorff(design, screenshot, WIDTH, HEIGHT, bbox, ignoreMask);

    expect(
      classifySameTokenRasterization(
        design,
        screenshot,
        WIDTH,
        HEIGHT,
        bbox,
        shape,
        ignoreMask,
        true,
      ),
    ).toMatchObject({ classification: "same-token-rasterization" });
  });
});
