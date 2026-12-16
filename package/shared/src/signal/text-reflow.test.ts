import { describe, expect, it } from "vitest";

import { RegionScoreSchema } from "../schema.js";

import { classifyTextReflow } from "./text-reflow.js";

const WIDTH = 30;
const HEIGHT = 30;
const WHITE = 255;

const paint = (pixels: Uint8ClampedArray, x: number, y: number): void => {
  const offset = (y * WIDTH + x) * 4;
  pixels[offset] = 0;
  pixels[offset + 1] = 0;
  pixels[offset + 2] = 0;
};

// 3x6 のベタ棒をグリフの見立てにする。1本が ~18px の墨 (= 半解像マスクで
// 6ブロック前後) になり、連結成分として安定して数えられる大きさ。
const paintBar = (pixels: Uint8ClampedArray, x0: number, y0: number): void => {
  for (let y = y0; y < y0 + 6; y++) {
    for (let x = x0; x < x0 + 3; x++) paint(pixels, x, y);
  }
};

const blank = (): Uint8ClampedArray => {
  const pixels = new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(WHITE);
  for (let pixel = 0; pixel < WIDTH * HEIGHT; pixel++) pixels[pixel * 4 + 3] = 255;
  return pixels;
};

// 7本の棒を2行に並べる。折り返し差は「行末の棒が次行の先頭に移る」形。
const designBars: (readonly [number, number])[] = [
  [3, 3],
  [9, 3],
  [15, 3],
  [21, 3],
  [3, 15],
  [9, 15],
  [15, 15],
];
const reflowedBars: (readonly [number, number])[] = [
  [3, 3],
  [9, 3],
  [15, 3],
  [3, 15],
  [9, 15],
  [15, 15],
  [21, 15],
];

const makeBlock = (bars: (readonly [number, number])[]): Uint8ClampedArray => {
  const pixels = blank();
  for (const [x, y] of bars) paintBar(pixels, x, y);
  return pixels;
};

const classify = (design: Uint8ClampedArray, screenshot: Uint8ClampedArray) =>
  classifyTextReflow(design, screenshot, WIDTH, HEIGHT, { x: 0, y: 0, w: WIDTH, h: HEIGHT });

const CARET_TEST_WIDTH = 120;
const CARET_TEST_HEIGHT = 50;

const blankCaretTest = (): Uint8ClampedArray => {
  const pixels = new Uint8ClampedArray(CARET_TEST_WIDTH * CARET_TEST_HEIGHT * 4).fill(WHITE);
  for (let pixel = 0; pixel < CARET_TEST_WIDTH * CARET_TEST_HEIGHT; pixel++) {
    pixels[pixel * 4 + 3] = 255;
  }
  return pixels;
};

const paintCaretTestPixel = (
  pixels: Uint8ClampedArray,
  x: number,
  y: number,
  color: readonly [number, number, number],
): void => {
  const offset = (y * CARET_TEST_WIDTH + x) * 4;
  pixels[offset] = color[0];
  pixels[offset + 1] = color[1];
  pixels[offset + 2] = color[2];
};

const paintCaretGlyph = (pixels: Uint8ClampedArray, x0: number, width: number): void => {
  for (let y = 12; y < 28; y += 1) {
    for (let x = x0; x < x0 + width; x += 1) {
      paintCaretTestPixel(pixels, x, y, [51, 51, 51]);
    }
  }
};

const paintCaret = (pixels: Uint8ClampedArray, x: number, width: number): void => {
  for (let y = 10; y < 30; y += 1) {
    for (let caretX = x; caretX < x + width; caretX += 1) {
      paintCaretTestPixel(pixels, caretX, y, [25, 196, 123]);
    }
  }
};

const makeCaretAdvanceImage = (
  shift: number,
  glyphWidths: readonly number[],
): Uint8ClampedArray => {
  const pixels = blankCaretTest();
  let x = 10 + shift;
  for (const width of glyphWidths) {
    paintCaretGlyph(pixels, x, width);
    x += width + 5;
  }
  paintCaret(pixels, shift === 0 ? 85 : 70, shift === 0 ? 2 : 1);
  return pixels;
};

const classifyCaretAdvance = (
  design: Uint8ClampedArray,
  screenshot: Uint8ClampedArray,
): ReturnType<typeof classifyTextReflow> =>
  classifyTextReflow(design, screenshot, CARET_TEST_WIDTH, CARET_TEST_HEIGHT, {
    x: 69,
    y: 8,
    w: 19,
    h: 24,
  });

describe("classifyTextReflow", () => {
  it("行またぎで配置が変わった同一文字列を折り返し差として分類する", () => {
    expect(classify(makeBlock(designBars), makeBlock(reflowedBars))).toMatchObject({
      classification: "text-block-reflow",
      designLineCount: 2,
      screenshotLineCount: 2,
      designComponentCount: 7,
      screenshotComponentCount: 7,
    });
  });

  it("行内でトラッキングだけが変わった同一文字列も分類する", () => {
    const tracked: (readonly [number, number])[] = [
      [3, 3],
      [10, 3],
      [17, 3],
      [23, 3],
      [4, 15],
      [11, 15],
      [18, 15],
    ];
    expect(classify(makeBlock(designBars), makeBlock(tracked))).toMatchObject({
      classification: "text-block-reflow",
    });
  });

  it("同じ成分構成の低コントラスト文字では芯の明暗差だけで扱わない", () => {
    // 1px 級の薄い本文は、描画器の hinting で最深画素の明度が大きく変わる。
    // 色相反転や別色ではなく同じ bg→fg 軸の正方向にある限り、文字列の
    // 成分数・総インク量を不変量として見る (designdiff#376)。
    const design = makeBlock(designBars);
    const screenshot = makeBlock(reflowedBars);
    for (let pixel = 0; pixel < WIDTH * HEIGHT; pixel++) {
      const offset = pixel * 4;
      if (design[offset] === 0) {
        design[offset] = design[offset + 1] = design[offset + 2] = 177;
      }
      if (screenshot[offset] === 0) {
        screenshot[offset] = screenshot[offset + 1] = screenshot[offset + 2] = 107;
      }
    }
    expect(classify(design, screenshot)).toMatchObject({ classification: "text-block-reflow" });
  });

  it("成分の切れ方だけが違う同一行は水平投影の波形で分類する", () => {
    // 薄色本文では、片側の AA だけが強インク閾値を割ってグリフ片が
    // 2つへ割れる。成分数だけを不変量にすると同じ文字列を落とすので、
    // 列方向インク投影が平行移動を除いて一致するかを併用する (designdiff#376)。
    const design = blank();
    for (const [x0, y0] of designBars) {
      for (let y = y0; y < y0 + 6; y++) {
        for (let x = x0; x < x0 + 3; x++) {
          const offset = (y * WIDTH + x) * 4;
          const value = x === x0 + 1 ? 220 : 177;
          design[offset] = design[offset + 1] = design[offset + 2] = value;
        }
      }
    }
    const screenshot = makeBlock(reflowedBars);
    for (let pixel = 0; pixel < WIDTH * HEIGHT; pixel++) {
      const offset = pixel * 4;
      if (screenshot[offset] === 0) {
        screenshot[offset] = screenshot[offset + 1] = screenshot[offset + 2] = 107;
      }
    }
    expect(classify(design, screenshot)).toMatchObject({ classification: "text-block-reflow" });
  });

  it("差分片が狭くても同じ行の水平移動は横方向の文脈で分類する", () => {
    // 進行量差では、差分クラスタは重なりが崩れた一部だけに細く残る。
    // 正方形へ広げると無関係な UI を縦に拾う一方、対応する文字本体を
    // 右端で切り落とす。行の高さへ留めて横だけ広げる (designdiff#376)。
    const width = 120;
    const height = 30;
    const makeWide = (positions: readonly number[]): Uint8ClampedArray => {
      const pixels = new Uint8ClampedArray(width * height * 4).fill(WHITE);
      for (let pixel = 0; pixel < width * height; pixel++) pixels[pixel * 4 + 3] = 255;
      for (const x0 of positions) {
        for (let y = 12; y < 22; y++) {
          for (let x = x0; x < x0 + 3; x++) {
            const offset = (y * width + x) * 4;
            pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = 0;
          }
        }
      }
      return pixels;
    };
    const design = makeWide([48, 60, 72]);
    const screenshot = makeWide([28, 40, 52]);
    expect(
      classifyTextReflow(design, screenshot, width, height, { x: 28, y: 12, w: 8, h: 10 }),
    ).toMatchObject({ classification: "text-block-reflow" });
  });

  it("複数色が混ざる同一行でも水平インク投影の一致で分類する", () => {
    // pill 内では緑アイコンとグレー文字が同じ進行量で動く。単一前景軸の
    // 検分は混色で成立しないが、行へ絞ったインク波形と色分布は保存される
    // (designdiff#376)。
    const width = 120;
    const height = 32;
    const makeWide = (xOffset: number): Uint8ClampedArray => {
      const pixels = new Uint8ClampedArray(width * height * 4).fill(WHITE);
      for (let pixel = 0; pixel < width * height; pixel++) pixels[pixel * 4 + 3] = 255;
      const paintWidePixel = (x: number, y: number, color: readonly [number, number, number]) => {
        const offset = (y * width + x) * 4;
        pixels[offset] = color[0];
        pixels[offset + 1] = color[1];
        pixels[offset + 2] = color[2];
      };
      for (let y = 11; y < 21; y++) {
        for (let x = 18 + xOffset; x < 26 + xOffset; x++) paintWidePixel(x, y, [25, 180, 95]);
      }
      // 右端の写真・丸アバターは行内テキストと同じ暗さでも、進行量差では
      // 動かない。波形証明へ混ぜると静止した大成分が本物の移動を埋める。
      for (let y = 0; y < height; y++) {
        for (let x = 104; x < width; x++) {
          const noise = ((x * 17 + y * 31) % 5) * 18;
          paintWidePixel(x, y, [45 + noise, 40 + noise, 38 + noise]);
        }
      }
      for (const [x0, glyphWidth] of [
        [34, 4],
        [46, 5],
        [60, 4],
      ] as const) {
        for (let y = 12; y < 22; y++) {
          for (let x = x0 + xOffset; x < x0 + xOffset + glyphWidth; x++) {
            paintWidePixel(x, y, [120, 120, 120]);
          }
        }
      }
      return pixels;
    };
    expect(
      classifyTextReflow(makeWide(0), makeWide(26), width, height, {
        x: 34,
        y: 12,
        w: 30,
        h: 10,
      }),
    ).toMatchObject({ classification: "text-block-reflow" });
  });

  it("インク波形が同じでも色の配置を入れ替えた行は扱わない", () => {
    // binary ink proof は形を色へ分解しないため、等面積の緑/灰成分を
    // 入れ替えても投影・総量・平均色が全部同じになる。色の座標対応を見ないと
    // 実トークン置換を平行移動と誤認する (designdiff#376)。
    const width = 120;
    const height = 32;
    const makeWide = (xOffset: number, swapColors: boolean): Uint8ClampedArray => {
      const pixels = new Uint8ClampedArray(width * height * 4).fill(WHITE);
      for (let pixel = 0; pixel < width * height; pixel++) pixels[pixel * 4 + 3] = 255;
      const paintWidePixel = (x: number, y: number, color: readonly [number, number, number]) => {
        const offset = (y * width + x) * 4;
        pixels[offset] = color[0];
        pixels[offset + 1] = color[1];
        pixels[offset + 2] = color[2];
      };
      for (const [x0, first] of [
        [20, true],
        [40, false],
      ] as const) {
        const useGreen = swapColors ? !first : first;
        const color: readonly [number, number, number] = useGreen ? [25, 180, 95] : [120, 120, 120];
        for (let y = 12; y < 22; y++) {
          for (let x = x0 + xOffset; x < x0 + xOffset + 4; x++) paintWidePixel(x, y, color);
        }
      }
      return pixels;
    };
    expect(
      classifyTextReflow(makeWide(0, false), makeWide(26, true), width, height, {
        x: 34,
        y: 12,
        w: 30,
        h: 10,
      }),
    ).toBeUndefined();
  });

  it("成分数が違うブロック (別の文字列) を扱わない", () => {
    const different: (readonly [number, number])[] = [...designBars, [21, 15], [3, 24]];
    expect(classify(makeBlock(designBars), makeBlock(different))).toBeUndefined();
  });

  it("インク量差が大きいブロック (太さ違い) を扱わない", () => {
    const screenshot = blank();
    for (const [x, y] of designBars) {
      paintBar(screenshot, x, y);
      paintBar(screenshot, x + 3, y);
    }
    expect(classify(makeBlock(designBars), screenshot)).toBeUndefined();
  });

  it("色相の違う画素が混ざった領域を扱わない", () => {
    const screenshot = makeBlock(reflowedBars);
    const colored = (1 * WIDTH + 1) * 4;
    screenshot[colored] = 200;
    screenshot[colored + 1] = 40;
    screenshot[colored + 2] = 40;
    expect(classify(makeBlock(designBars), screenshot)).toBeUndefined();
  });

  it("前景の無い領域 (要素欠落) を扱わない", () => {
    expect(classify(makeBlock(designBars), blank())).toBeUndefined();
  });

  it("ベタ面トークン差を扱わない", () => {
    const design = blank();
    const screenshot = blank();
    for (let pixel = 0; pixel < WIDTH * HEIGHT; pixel++) {
      for (let channel = 0; channel < 3; channel++) screenshot[pixel * 4 + channel] = 248;
    }
    expect(classify(design, screenshot)).toBeUndefined();
  });

  it("完全一致のブロック (差分なし) を扱わない", () => {
    expect(classify(makeBlock(designBars), makeBlock(designBars))).toBeUndefined();
  });

  // designdiff#235: 両側の連結成分数が0だと成分差が 0/0 = NaN になり、
  // しきい値比較をすり抜けて「折り返し」と誤認されていた。
  it("グリフと数えられる墨が無い点描だけの領域を扱わない", () => {
    const design = blank();
    const screenshot = blank();
    for (const x of [5, 12, 19]) {
      paint(design, x, 5);
      paint(screenshot, x, 20);
    }
    expect(classify(design, screenshot)).toBeUndefined();
  });

  it("進行量差で動いたキャレットを周囲の同一テキスト波形で分類する", () => {
    const design = makeCaretAdvanceImage(0, [3, 2, 4, 3, 2, 3, 4]);
    const screenshot = makeCaretAdvanceImage(3, [3, 2, 4, 3, 2, 3, 4]);
    expect(classifyCaretAdvance(design, screenshot)).toMatchObject({
      classification: "text-block-reflow",
    });
  });

  it("差分片が片側キャレットだけでも対応するキャレットを探索して分類する", () => {
    // 進行量差では、片側のキャレットだけが小さな差分片として残る。
    // bbox の数px内しか見ないと対応する縦棒を見つけられず、実装上は
    // 同じ文字列でも critical へ残る (designdiff#376)。
    const design = makeCaretAdvanceImage(0, [3, 2, 4, 3, 2, 3, 4]);
    const screenshot = makeCaretAdvanceImage(3, [3, 2, 4, 3, 2, 3, 4]);
    expect(
      classifyTextReflow(design, screenshot, CARET_TEST_WIDTH, CARET_TEST_HEIGHT, {
        x: 69,
        y: 8,
        w: 4,
        h: 24,
      }),
    ).toMatchObject({ classification: "text-block-reflow" });
  });

  it("キャレットが動いてもテキスト波形が違う置換を扱わない", () => {
    const design = makeCaretAdvanceImage(0, [3, 2, 4, 3, 2, 3, 4]);
    const screenshot = makeCaretAdvanceImage(3, [5, 1, 2, 4, 3, 1, 5]);
    expect(classifyCaretAdvance(design, screenshot)).toBeUndefined();
  });

  it("キャレット色と同じ色相でもキャレット列から離れた実体差は隠さない", () => {
    // キャレットの彩度だけを頼りに窓全体を外すと、同じ緑の装飾や本文まで
    // 証拠から消える。差分を隠す用途に広がらないよう、外すのは検出した
    // キャレット列の近傍だけに限る (designdiff#376)。
    const design = makeCaretAdvanceImage(0, [3, 2, 4, 3, 2, 3, 4]);
    const screenshot = makeCaretAdvanceImage(3, [3, 2, 4, 3, 2, 3, 4]);
    for (let y = 12; y < 28; y++) {
      for (let x = 62; x < 66; x++) {
        paintCaretTestPixel(design, x, y, [25, 196, 123]);
      }
    }
    expect(classifyCaretAdvance(design, screenshot)).toBeUndefined();
  });

  it("分類できた証拠は RegionScore の textReflow スキーマを満たす", () => {
    const evidence = classify(makeBlock(designBars), makeBlock(reflowedBars));
    expect(evidence).toBeDefined();
    const parsed = RegionScoreSchema.shape.textReflow.safeParse({
      ...evidence,
      memberRegionIds: ["region-0"],
    });
    expect(parsed.success).toBe(true);
    expect(Number.isFinite(evidence?.inkCoverageDelta)).toBe(true);
  });
});
