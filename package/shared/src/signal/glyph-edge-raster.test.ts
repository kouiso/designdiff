import { describe, expect, it } from "vitest";

import {
  classifyGlyphEdgeRasterization,
  classifySameTokenRasterization,
  classifyShapeComponentRasterization,
  colorsShareRasterAxis,
  estimateContentOffset,
  foregroundExtreme,
  inkCoverage,
  isOnAxisBlend,
  resolveMatchingBackground,
} from "./glyph-edge-raster.js";

const WIDTH = 9;
const HEIGHT = 9;
const WHITE = 255;

const makeGlyph = (edgeValue: number, xOffset = 0, coreHeight = 5): Uint8ClampedArray => {
  const pixels = new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(WHITE);
  for (let pixel = 0; pixel < WIDTH * HEIGHT; pixel++) pixels[pixel * 4 + 3] = 255;
  const coreX = 4 + xOffset;
  const edgeX = coreX - 1;
  if (edgeX < 0 || coreX >= WIDTH || coreHeight <= 0 || 2 + coreHeight > HEIGHT) {
    throw new RangeError("glyph fixture coordinates are outside the canvas");
  }
  for (let y = 2; y < 2 + coreHeight; y++) {
    for (const [x, value] of [
      [edgeX, edgeValue],
      [coreX, 0],
    ] as const) {
      const offset = (y * WIDTH + x) * 4;
      pixels[offset] = value;
      pixels[offset + 1] = value;
      pixels[offset + 2] = value;
    }
  }
  return pixels;
};

const classify = (design: Uint8ClampedArray, screenshot: Uint8ClampedArray) =>
  classifyGlyphEdgeRasterization(design, screenshot, WIDTH, HEIGHT, { x: 2, y: 1, w: 5, h: 7 });

describe("classifyGlyphEdgeRasterization", () => {
  it("同じcore形状で中間alphaだけが違う描画を分類する", () => {
    expect(classify(makeGlyph(96), makeGlyph(144))).toMatchObject({
      classification: "glyph-edge-rasterization",
      changedPixelCount: 5,
      backgroundHex: "#FFFFFF",
      foregroundHex: "#000000",
    });
  });

  it("1px移動をglyph edgeとして扱わない", () => {
    expect(classify(makeGlyph(96), makeGlyph(96, 1))).toBeUndefined();
  });

  it("文字サイズと行高に相当するcore形状差を扱わない", () => {
    expect(classify(makeGlyph(96, 0, 5), makeGlyph(96, 0, 4))).toBeUndefined();
  });

  it("ベタ面トークン差を扱わない", () => {
    const design = new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(255);
    const screenshot = new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(248);
    expect(classify(design, screenshot)).toBeUndefined();
  });

  it("左右端を越えた別行のcoreを隣接扱いしない", () => {
    const design = new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(255);
    const screenshot = Uint8ClampedArray.from(design);
    const edgeIndex = 3 * WIDTH * 4;
    const wrappedCoreIndex = (1 * WIDTH + WIDTH - 1) * 4;
    for (let channel = 0; channel < 3; channel++) {
      design[edgeIndex + channel] = 96;
      screenshot[edgeIndex + channel] = 144;
      design[wrappedCoreIndex + channel] = 0;
      screenshot[wrappedCoreIndex + channel] = 0;
    }

    expect(
      classifyGlyphEdgeRasterization(design, screenshot, WIDTH, HEIGHT, {
        x: 0,
        y: 0,
        w: WIDTH,
        h: HEIGHT,
      }),
    ).toBeUndefined();
  });

  it("範囲外fixtureを拒否する", () => {
    expect(() => makeGlyph(96, -4)).toThrow(RangeError);
    expect(() => makeGlyph(96, 0, HEIGHT)).toThrow(RangeError);
  });
});

const classifySameToken = (
  design: Uint8ClampedArray,
  screenshot: Uint8ClampedArray,
  topologyShape = 0.1,
  allowThinStroke = false,
) =>
  classifySameTokenRasterization(
    design,
    screenshot,
    WIDTH,
    HEIGHT,
    { x: 1, y: 1, w: 7, h: 7 },
    topologyShape,
    undefined,
    allowThinStroke,
  );

describe("classifySameTokenRasterization", () => {
  it("同一トークンで位置ずれしたグリフを同一トークン差として分類する", () => {
    expect(classifySameToken(makeGlyph(96), makeGlyph(96, 1))).toMatchObject({
      classification: "same-token-rasterization",
      backgroundHex: "#FFFFFF",
      foregroundHex: "#000000",
    });
  });

  it("被覆差だけの同一位置グリフも分類する", () => {
    expect(classifySameToken(makeGlyph(96), makeGlyph(144))).toMatchObject({
      classification: "same-token-rasterization",
    });
  });

  it("トポロジ差が大きい領域 (グリフ欠落) を扱わない", () => {
    // 片方だけにグリフがあると欠落側のエッジが空隙を作る。
    // builder 由来の Hausdorff 値が閾値を越えた入力は分類を拒否する。
    const blank = new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(255);
    for (let pixel = 0; pixel < WIDTH * HEIGHT; pixel++) blank[pixel * 4 + 3] = 255;
    expect(classifySameToken(makeGlyph(96), blank, 0.4)).toBeUndefined();
  });

  it("背景が知覚閾値未満でずれても、同じ細ストロークの被覆差は分類する", () => {
    // 半透明の入力欄や色管理の丸めでは、同じ背景トークンが片側だけ
    // 数ch 薄く出る。白→#FBFDFC は ΔE2000 約1.33 で、残差計測でも
    // critical にならないずれなので、細ストローク証明だけを止めない (designdiff#376)。
    const design = makeGlyph(96);
    const screenshot = makeGlyph(144);
    for (let pixel = 0; pixel < WIDTH * HEIGHT; pixel++) {
      const offset = pixel * 4;
      if (
        screenshot[offset] === 255 &&
        screenshot[offset + 1] === 255 &&
        screenshot[offset + 2] === 255
      ) {
        screenshot[offset] = 251;
        screenshot[offset + 1] = 253;
        screenshot[offset + 2] = 252;
      }
    }
    expect(classifySameToken(design, screenshot, 0.1, true)).toMatchObject({
      classification: "same-token-rasterization",
    });
  });

  it("知覚差のある背景色へ独立正規化で逃げる細ストローク証明はしない", () => {
    // 片側正規化は丸め誤差を吸収するための物で、背景トークンの置換を
    // グリフ差として消す逃げ道ではない。白→#E6F0EB は ΔE2000 が2を大きく
    // 越えるので、同じストロークでも別背景の実害として残す。
    const design = makeGlyph(96);
    const screenshot = makeGlyph(144);
    for (let pixel = 0; pixel < WIDTH * HEIGHT; pixel++) {
      const offset = pixel * 4;
      if (
        screenshot[offset] === 255 &&
        screenshot[offset + 1] === 255 &&
        screenshot[offset + 2] === 255
      ) {
        screenshot[offset] = 230;
        screenshot[offset + 1] = 240;
        screenshot[offset + 2] = 235;
      }
    }
    expect(classifySameToken(design, screenshot, 0.1, true)).toBeUndefined();
  });

  it("静止した別色の文脈が混ざっても、変化した細ストロークが同一軸なら分類する", () => {
    // 実画面のテキスト片の周囲にはアイコンや装飾など別トークンが残る。
    // それらが両側で一致している限り差分ではないので、同一トークン証明の
    // 対象外にしないと、証明窓を広げるほど無関係な色で誤 FAIL になる (designdiff#376)。
    const design = makeGlyph(96);
    const screenshot = makeGlyph(144);
    for (const pixels of [design, screenshot]) {
      const colored = (1 * WIDTH + 1) * 4;
      pixels[colored] = 30;
      pixels[colored + 1] = 180;
      pixels[colored + 2] = 90;
    }
    expect(classifySameToken(design, screenshot)).toMatchObject({
      classification: "same-token-rasterization",
    });
  });

  it("色相の違う画素が混ざった領域を扱わない", () => {
    const design = makeGlyph(96);
    const screenshot = makeGlyph(96, 1);
    const colored = (8 * WIDTH + 2) * 4;
    screenshot[colored] = 200;
    screenshot[colored + 1] = 40;
    screenshot[colored + 2] = 40;
    expect(classifySameToken(design, screenshot)).toBeUndefined();
  });

  it("インク量差が大きい領域 (太さ違い) を扱わない", () => {
    const design = makeGlyph(96);
    const screenshot = makeGlyph(96);
    // 太字化相当: core の右隣に同じ高さの列を追加して墨量を約1.5倍にする。
    const extraX = 5;
    for (let y = 2; y < 7; y++) {
      const offset = (y * WIDTH + extraX) * 4;
      screenshot[offset] = 0;
      screenshot[offset + 1] = 0;
      screenshot[offset + 2] = 0;
    }
    expect(classifySameToken(design, screenshot)).toBeUndefined();
  });

  it("前景の無い領域 (要素欠落) を扱わない", () => {
    const blank = new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(255);
    for (let pixel = 0; pixel < WIDTH * HEIGHT; pixel++) blank[pixel * 4 + 3] = 255;
    expect(classifySameToken(makeGlyph(96), blank)).toBeUndefined();
  });

  it("ベタ面トークン差を扱わない", () => {
    const design = new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(255);
    const screenshot = new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(248);
    expect(classifySameToken(design, screenshot)).toBeUndefined();
  });

  const BIG = 40;
  const bigPixels = (stems: number[]): Uint8ClampedArray => {
    const pixels = new Uint8ClampedArray(BIG * BIG * 4).fill(255);
    for (let pixel = 0; pixel < BIG * BIG; pixel++) pixels[pixel * 4 + 3] = 255;
    for (const x of stems) {
      for (let y = 10; y < 27; y++) {
        const offset = (y * BIG + x) * 4;
        pixels[offset] = 51;
        pixels[offset + 1] = 51;
        pixels[offset + 2] = 51;
      }
    }
    return pixels;
  };

  it("トポロジ強一致の窓ではインク量差を 0.35 まで許す", () => {
    // 縁の位置が同一なのにインク量だけ増えるのはフォント版違いのラスタライザ差
    // (例: Figma 側 SemiBold と同梱 Inter の stem 差で約30%)。shape<=0.12 の
    // 窓では inkLimit が緩和閾値になる。
    const design = bigPixels([10, 14, 19]);
    const screenshot = bigPixels([10, 14, 19]);
    // 既存 stem の脇に列を足して墨量を約30%増やす (51px→73px)。
    for (let y = 10; y < 27; y++) {
      const offset = (y * BIG + 11) * 4;
      screenshot[offset] = 51;
      screenshot[offset + 1] = 51;
      screenshot[offset + 2] = 51;
    }
    for (let y = 10; y < 15; y++) {
      const offset = (y * BIG + 12) * 4;
      screenshot[offset] = 51;
      screenshot[offset + 1] = 51;
      screenshot[offset + 2] = 51;
    }
    const evidence = classifySameTokenRasterization(
      design,
      screenshot,
      BIG,
      BIG,
      { x: 8, y: 8, w: 14, h: 20 },
      0.1,
    );
    expect(evidence).toMatchObject({
      classification: "same-token-rasterization",
      inkLimit: 0.35,
    });
    expect(evidence?.inkCoverageDelta).toBeGreaterThan(0.25);
  });

  it("緩和インク上限内でも中心線が拡幅した weight 置換は扱わない", () => {
    // Regular↔Bold 相当: 低alpha足跡の質量幅は1.5倍、高alpha核は1列から
    // 3列へ広がる。インク量差は緩和上限0.35内なので、上限だけでは
    // この置換を弾けない (designdiff#451)。
    const weightStroke = (edgeValue: number): Uint8ClampedArray => {
      const pixels = canvas(9, [255, 255, 255]);
      for (let y = 2; y < 7; y++) {
        paint(pixels, 9, 4, y, [0, 0, 0]);
        paint(pixels, 9, 3, y, [edgeValue, edgeValue, edgeValue]);
        paint(pixels, 9, 5, y, [edgeValue, edgeValue, edgeValue]);
      }
      return pixels;
    };
    expect(
      classifySameTokenRasterization(
        weightStroke(128),
        weightStroke(0),
        WIDTH,
        HEIGHT,
        { x: 1, y: 1, w: 7, h: 7 },
        0,
        undefined,
        true,
      ),
    ).toBeUndefined();
  });

  it("高インク被覆差だけでは weight 置換と断定せず従来どおり証明する", () => {
    // 入口のインク量差は0.30を越えるが、足跡幅と中心線幅の組合せは
    // Regular→Bold の帯に入らない。インク量だけで受け入れ済みの
    // 同-weight差を戻さない対照。
    const weightStroke = (edgeValue: number): Uint8ClampedArray => {
      const pixels = canvas(9, [255, 255, 255]);
      for (let y = 2; y < 7; y++) {
        paint(pixels, 9, 4, y, [0, 0, 0]);
        paint(pixels, 9, 3, y, [edgeValue, edgeValue, edgeValue]);
        paint(pixels, 9, 5, y, [edgeValue, edgeValue, edgeValue]);
      }
      return pixels;
    };
    const evidence = classifySameTokenRasterization(
      weightStroke(180),
      weightStroke(90),
      WIDTH,
      HEIGHT,
      { x: 1, y: 1, w: 7, h: 7 },
      0,
      undefined,
      true,
    );
    expect(evidence).toMatchObject({ classification: "same-token-rasterization" });
    expect(evidence?.inkCoverageDelta).toBeGreaterThan(0.3);
  });

  it("トポロジ一致が弱い窓ではインク量差 0.25 超を扱わない", () => {
    const design = bigPixels([10, 14, 19]);
    const screenshot = bigPixels([10, 14, 19]);
    for (let y = 10; y < 27; y++) {
      const offset = (y * BIG + 11) * 4;
      screenshot[offset] = 51;
      screenshot[offset + 1] = 51;
      screenshot[offset + 2] = 51;
    }
    for (let y = 10; y < 15; y++) {
      const offset = (y * BIG + 12) * 4;
      screenshot[offset] = 51;
      screenshot[offset + 1] = 51;
      screenshot[offset + 2] = 51;
    }
    expect(
      classifySameTokenRasterization(
        design,
        screenshot,
        BIG,
        BIG,
        { x: 8, y: 8, w: 14, h: 20 },
        0.2,
      ),
    ).toBeUndefined();
  });

  it("生トポロジが門を割っても平行移動済み形状差で再判定する", () => {
    // ±3px の平行移動は生 Hausdorff で 0.25 を越えるが、移動を除けば形状は
    // 同一。ラスタライザ差由来のオフセットを救済する。
    expect(classifySameToken(makeGlyph(96), makeGlyph(96, 2), 0.4)).toMatchObject({
      classification: "same-token-rasterization",
      inkLimit: 0.35,
    });
  });

  it("平行移動では説明できない別トポロジは再判定でも扱わない", () => {
    // stem の本数は同じだが位置関係が遠すぎて ±3px の平行移動では
    // 一致しない。インク量は同一なので形状側の拘束で弾く。
    const design = bigPixels([10, 14, 19]);
    const screenshot = bigPixels([28, 33]);
    expect(
      classifySameTokenRasterization(
        design,
        screenshot,
        BIG,
        BIG,
        { x: 8, y: 8, w: 14, h: 20 },
        0.4,
      ),
    ).toBeUndefined();
  });

  it("証明枠の縁をグリフが占有する小窓でも拡大枠で同一トークンを証明する", () => {
    // 実測パターン (designdiff#232): 窓縁を別 stem が埋めて背景支配率が
    // 40% を割るクラスタ。halo を広げた窓では縁が白に戻り証明が成立する。
    const design = bigPixels([10, 14, 19]);
    const screenshot = bigPixels([11, 15, 20]);
    for (let x = 10; x <= 20; x++) {
      const offset = (10 * BIG + x) * 4;
      design[offset] = design[offset + 1] = design[offset + 2] = 51;
      screenshot[offset] = screenshot[offset + 1] = screenshot[offset + 2] = 51;
    }
    const bbox = { x: 12, y: 12, w: 6, h: 12 };
    expect(classifySameTokenRasterization(design, screenshot, BIG, BIG, bbox, 0.1)).toMatchObject({
      classification: "same-token-rasterization",
    });
  });
});

describe("colorsShareRasterAxis", () => {
  it("同じ背景を挟んだ明暗反転は同一の被覆軸として扱わない", () => {
    // bg=128 に対して 32 と 224 はどちらも一直線上だが、進む向きが逆である。
    // 残差だけ見ると反転トークンまで被覆差と誤認する (designdiff#376)。
    expect(colorsShareRasterAxis([128, 128, 128], [32, 32, 32], [224, 224, 224])).toBe(false);
  });
});

describe("shifted sampling と ignoreMask", () => {
  const shiftedMaskedFixture = (maskedColor: readonly number[] = [0, 0, 0]) => {
    const width = 8;
    const pixels = new Uint8ClampedArray(width * 4).fill(255);
    for (let pixel = 0; pixel < width; pixel++) pixels[pixel * 4 + 3] = 255;
    for (let channel = 0; channel < 3; channel++) {
      pixels[(0 * width + 3) * 4 + channel] = maskedColor[channel];
    }
    const ignoreMask = new Uint8Array(width);
    ignoreMask[3] = 1;
    return { pixels, width, ignoreMask };
  };

  it("オフセット参照先が ignoreMask なら軸検分へ混ぜない", () => {
    // マスクした画素を 1px ずらして読むと、除外したはずの別トークンが
    // foreground 推定や軸検査へ漏れる。ずれ後の参照先も除外しないと、
    // マスクの意味が移動量だけずれてしまう (designdiff#376)。
    const { pixels, width, ignoreMask } = shiftedMaskedFixture([255, 0, 0]);
    expect(
      isOnAxisBlend(
        pixels,
        width,
        { left: 2, top: 0, right: 5, bottom: 1 },
        [255, 255, 255],
        [0, 0, 0],
        ignoreMask,
        { dx: 1, dy: 0 },
      ),
    ).toBe(true);
  });

  it("オフセット参照先が ignoreMask ならインク量へ数えない", () => {
    const { pixels, width, ignoreMask } = shiftedMaskedFixture();
    expect(
      inkCoverage(
        pixels,
        width,
        { left: 2, top: 0, right: 5, bottom: 1 },
        [255, 255, 255],
        [0, 0, 0],
        ignoreMask,
        { dx: 1, dy: 0 },
      ),
    ).toBe(0);
  });
});

describe("classifySameTokenRasterization 細ストローク緩和段 (designdiff#243)", () => {
  const THIN = 40;
  const THIN_BBOX = { x: 8, y: 8, w: 22, h: 21 };
  const thinStems = (
    stems: readonly number[],
    value: number,
    extraColumn = 0,
  ): Uint8ClampedArray => {
    const pixels = canvas(THIN, [255, 255, 255]);
    for (const x of stems) {
      for (let dx = 0; dx <= extraColumn; dx++) {
        for (let y = 10; y < 27; y++) paint(pixels, THIN, x + dx, y, [value, value, value]);
      }
    }
    return pixels;
  };

  it("極値がトークン色に届かない細ストロークの被覆差を証明する", () => {
    // 1px未満ストロークでは最深画素が真のfg色に届かず、fg極値差が厳格段の
    // 閾値 (24) を超えて誤FAILになる実測パターン。
    const design = thinStems([10, 14, 19], 51);
    const screenshot = thinStems([10, 14, 19], 120);
    const evidence = classifySameTokenRasterization(
      design,
      screenshot,
      THIN,
      THIN,
      THIN_BBOX,
      0.3,
      undefined,
      true,
    );
    expect(evidence).toMatchObject({ classification: "same-token-rasterization" });
    expect(evidence?.thinStroke).toBeDefined();
  });

  it("被覆差に±1pxドリフトが重なった細ストロークを証明する", () => {
    const design = thinStems([10, 14, 19], 51);
    const screenshot = thinStems([11, 15, 20], 120);
    const evidence = classifySameTokenRasterization(
      design,
      screenshot,
      THIN,
      THIN,
      THIN_BBOX,
      0.3,
      undefined,
      true,
    );
    expect(evidence?.thinStroke).toBeDefined();
  });

  it("strict段のインク上限を越えたweight置換は細ストローク緩和段でも証明しない", () => {
    // Regular→Bold 相当はインク量差が0.35を越えてstrict段の証明自体が立たない。
    // その場合でも細ストロークの足跡条件だけで救済へ回ると、線幅が1.5倍級に
    // 増えた置換をpassへ繋げる (designdiff#451)。
    const weightStroke = (edgeValue: number): Uint8ClampedArray => {
      const pixels = canvas(9, [255, 255, 255]);
      for (let y = 2; y < 7; y++) {
        paint(pixels, 9, 4, y, [0, 0, 0]);
        paint(pixels, 9, 3, y, [edgeValue, edgeValue, edgeValue]);
        paint(pixels, 9, 5, y, [edgeValue, edgeValue, edgeValue]);
      }
      return pixels;
    };
    expect(
      classifySameTokenRasterization(
        weightStroke(140),
        weightStroke(0),
        WIDTH,
        HEIGHT,
        { x: 1, y: 1, w: 7, h: 7 },
        0,
        undefined,
        true,
      ),
    ).toBeUndefined();
  });

  it("細ストロークの同-weight被覆差はweight検証追加後も証明する", () => {
    // 低alpha足跡の幅が同じ被覆差は weight 置換ではない。中心線検分を
    // 緩和段へ足しても、受け入れ済みのラスタライザ差を戻さない対照。
    const design = thinStems([10, 14, 19], 180);
    const screenshot = thinStems([10, 14, 19], 90);
    const evidence = classifySameTokenRasterization(
      design,
      screenshot,
      THIN,
      THIN,
      THIN_BBOX,
      0.3,
      undefined,
      true,
    );
    expect(evidence?.thinStroke).toBeDefined();
  });

  it("±1pxを超えるドリフトは緩和段でも証明しない", () => {
    // 2px移動は offset 探索範囲 (±1) に入らず、どの窓でも新規強インク率が
    // 閾値を超えるため弾かれる。意図した位置ずれの検出漏れを防ぐ対照。
    const design = thinStems([10, 14, 19], 51);
    const screenshot = thinStems([12, 16, 21], 120);
    expect(
      classifySameTokenRasterization(
        design,
        screenshot,
        THIN,
        THIN,
        THIN_BBOX,
        0.3,
        undefined,
        true,
      ),
    ).toBeUndefined();
  });

  it("ストローク太さの変更は新規強インク率で弾く", () => {
    // 同一グリフの被覆差 (correct) ではなく、周縁に強インクの環が足される
    // 線幅差 (linewidth) は新規強インク率 > 0.38 となり証明を拒否する。
    const design = thinStems([10, 14, 19], 51);
    const screenshot = thinStems([10, 14, 19], 51, 1);
    expect(
      classifySameTokenRasterization(
        design,
        screenshot,
        THIN,
        THIN,
        THIN_BBOX,
        0.3,
        undefined,
        true,
      ),
    ).toBeUndefined();
  });

  it("近接した3本のうち1本だけが欠けた差は緩和段でも弾く", () => {
    // 足跡の総量は残った2本が支配し、集計比だけでは欠落を薄められる。
    // 中心線の対応が無い stem を欠落として残す対照 (designdiff#376)。
    const design = thinStems([10, 14, 19], 51);
    const screenshot = thinStems([10, 14], 120);
    expect(
      classifySameTokenRasterization(
        design,
        screenshot,
        THIN,
        THIN,
        THIN_BBOX,
        0.45,
        undefined,
        true,
      ),
    ).toBeUndefined();
  });

  it("低コントラストでも中心線の無い stem 欠落を被覆差へ通さない", () => {
    // AA で芯色が薄いと連結成分の輪郭は不安定だが、3本→2本の欠落は
    // 足跡比 1.5・新規強インク率 0.33 と集計の緩和域へ入る。低コントラストを
    // 理由に成分支持の検分を外すと、本物の要素欠落をラスタライザ差と誤認する。
    const design = thinStems([10, 14, 19], 200);
    const screenshot = thinStems([10, 14], 200);
    expect(
      classifySameTokenRasterization(
        design,
        screenshot,
        THIN,
        THIN,
        THIN_BBOX,
        0.45,
        undefined,
        true,
      ),
    ).toBeUndefined();
  });

  it("トポロジが壊れた差 (グリフ欠落) は緩和段でも弾く", () => {
    // 欠落側の強インク消失が足跡比・新規強インク率の両閾値を超える量の
    // 差は、被覆差ではなく要素の欠落として弾く。
    const design = thinStems([10, 14, 19], 51);
    const screenshot = thinStems([10], 120);
    expect(
      classifySameTokenRasterization(
        design,
        screenshot,
        THIN,
        THIN,
        THIN_BBOX,
        0.45,
        undefined,
        true,
      ),
    ).toBeUndefined();
  });

  it("孤立成分証明では成分の移動量を contentOffset へ出す", () => {
    // 孤立形状の証明は静対応の相関探索を通らない。それでも利用者が
    // 位置ずれを詰められるよう、shapeComponent が内部で確定した移動量を
    // 共通の position diagnostic へ載せる (designdiff#376)。
    const size = 64;
    const make = (x0: number, color: readonly number[]): Uint8ClampedArray => {
      const pixels = new Uint8ClampedArray(size * size * 4);
      for (let pixel = 0; pixel < size * size; pixel++) {
        const offset = pixel * 4;
        pixels[offset] = 255;
        pixels[offset + 1] = 255;
        pixels[offset + 2] = 255;
        pixels[offset + 3] = 255;
      }
      for (let y = 20; y < 32; y++) {
        for (let x = x0; x < x0 + 12; x++) {
          const dx = x - (x0 + 5.5);
          const dy = y - 25.5;
          if (dx * dx + dy * dy > 30) continue;
          const offset = (y * size + x) * 4;
          pixels[offset] = color[0];
          pixels[offset + 1] = color[1];
          pixels[offset + 2] = color[2];
        }
      }
      return pixels;
    };
    const evidence = classifySameTokenRasterization(
      make(16, [120, 120, 120]),
      make(20, [25, 180, 95]),
      size,
      size,
      { x: 16, y: 20, w: 24, h: 16 },
      0.6,
      undefined,
      true,
    );
    expect(evidence?.shapeComponent?.dx).toBe(4);
    expect(evidence?.contentOffset?.dx).toBe(4);
    expect(evidence?.contentOffset?.peak).toBeGreaterThanOrEqual(0.8);
  });

  it("無彩色のまま 8px 動いた孤立成分は色相なしを recolor と誤認せず証明する", () => {
    // グレー文字は chroma ベクトルが 0 になり、色差 cosine が意味を持たない。
    // 0 同士の cosine 0 を色置換と読むと、フォント進行量で動いた本文まで
    // recolored shift cap で弾いてしまう (designdiff#376)。
    const size = 64;
    const make = (x0: number, color: readonly number[]): Uint8ClampedArray => {
      const pixels = canvas(size, [255, 255, 255]);
      for (let y = 20; y < 36; y++) {
        for (let x = x0; x < x0 + 12; x++) {
          const inside = (x - (x0 + 5.5)) ** 2 + (y - 27.5) ** 2 <= 42;
          if (inside) paint(pixels, size, x, y, color);
        }
      }
      return pixels;
    };
    const evidence = classifyShapeComponentRasterization(
      make(16, [120, 120, 120]),
      make(24, [120, 120, 120]),
      size,
      size,
      { x: 16, y: 20, w: 24, h: 16 },
    );
    expect(evidence?.shapeComponent?.dx).toBe(8);
    expect(evidence?.shapeComponent?.recolored).toBe(false);
  });

  it("移動した細線だけが一致しても無関係な背景差が支配する広い領域は証明しない", () => {
    // 形状証明は成分の対応を見るもので、領域内の全差分を説明する証明ではない。
    // 小さい線が同じでも、周囲の帯状背景差まで同じ proof で消えると
    // 実害を見逃す (designdiff#376)。
    const size = 200;
    const design = canvas(size, [255, 255, 255]);
    const screenshot = Uint8ClampedArray.from(design);
    for (let y = 40; y < 95; y++) {
      if (y >= 44 && y < 59) continue;
      for (let x = 0; x < size; x++) paint(screenshot, size, x, y, [240, 240, 240]);
    }
    for (let x = 10; x < 110; x++) paint(design, size, x, 50, [51, 51, 51]);
    for (let x = 10; x < 110; x++) paint(screenshot, size, x, 52, [51, 51, 51]);

    expect(
      classifyShapeComponentRasterization(design, screenshot, size, size, {
        x: 0,
        y: 40,
        w: size,
        h: 55,
      }),
    ).toBeUndefined();
  });

  it("複数グリフが同じ水平移動を共有する行は成分列の一致で証明する", () => {
    // フォント進行量差では、個々の差分片は孤立していなくても、行内の
    // 複数グリフが同じ dx/dy と形を保つ。単一孤立成分だけを見ると
    // 片側でクリップされた行末を落とす (designdiff#376)。
    const width = 120;
    const height = 40;
    const make = (xOffset: number): Uint8ClampedArray => {
      const pixels = new Uint8ClampedArray(width * height * 4);
      for (let pixel = 0; pixel < width * height; pixel++) {
        const offset = pixel * 4;
        pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = 255;
        pixels[offset + 3] = 255;
      }
      for (const [x0, glyphWidth, glyphHeight] of [
        [20, 5, 8],
        [40, 4, 10],
        [60, 6, 7],
      ] as const) {
        for (let y = 12; y < 12 + glyphHeight; y++) {
          for (let x = x0 + xOffset; x < x0 + xOffset + glyphWidth; x++) {
            const offset = (y * width + x) * 4;
            pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = 110;
          }
        }
      }
      return pixels;
    };
    const evidence = classifyShapeComponentRasterization(make(0), make(26), width, height, {
      x: 20,
      y: 12,
      w: 70,
      h: 12,
    });
    expect(evidence?.shapeComponent?.dx).toBe(26);
    expect(evidence?.shapeComponent?.matchedComponentCount).toBe(3);
  });

  it("上限ちょうど 32px 幅の成分も共有移動の証明対象へ入れる", () => {
    // shape 成分の right/bottom は半開区間なので、幅は right-left。
    // inclusive と読み違えると上限 32px の成分を 33px と誤計して捨て、
    // 太字化していない幅いっぱいのグリフ移動を証明できない (designdiff#376)。
    const width = 150;
    const height = 40;
    const make = (xOffset: number): Uint8ClampedArray => {
      const pixels = new Uint8ClampedArray(width * height * 4);
      for (let pixel = 0; pixel < width * height; pixel++) {
        const offset = pixel * 4;
        pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = 255;
        pixels[offset + 3] = 255;
      }
      for (const x0 of [4, 44, 84]) {
        for (let y = 12; y < 18; y++) {
          for (let x = x0 + xOffset; x < x0 + xOffset + 32; x++) {
            const offset = (y * width + x) * 4;
            pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = 110;
          }
        }
      }
      return pixels;
    };
    const evidence = classifyShapeComponentRasterization(make(0), make(8), width, height, {
      x: 4,
      y: 12,
      w: 120,
      h: 6,
    });
    expect(evidence?.shapeComponent?.dx).toBe(8);
    expect(evidence?.shapeComponent?.matchedComponentCount).toBe(3);
  });

  it("色が変わった孤立成分を大きく動かした配置差は raster 差として扱わない", () => {
    // フォント進行量に連れる 1-3px の描画位置差と、利用者が意図して
    // 動かした 8px 級の配置差は分ける必要がある。色まで変わった孤立
    // アイコンを大移動のまま形状一致だけで通すと、本物のレイアウト差を
    // 隠してしまう (designdiff#376)。
    const size = 64;
    const make = (x0: number, color: readonly number[]): Uint8ClampedArray => {
      const pixels = new Uint8ClampedArray(size * size * 4);
      for (let pixel = 0; pixel < size * size; pixel++) {
        const offset = pixel * 4;
        pixels[offset] = 255;
        pixels[offset + 1] = 255;
        pixels[offset + 2] = 255;
        pixels[offset + 3] = 255;
      }
      for (let y = 20; y < 32; y++) {
        for (let x = x0; x < x0 + 12; x++) {
          const dx = x - (x0 + 5.5);
          const dy = y - 25.5;
          if (dx * dx + dy * dy > 30) continue;
          const offset = (y * size + x) * 4;
          pixels[offset] = color[0];
          pixels[offset + 1] = color[1];
          pixels[offset + 2] = color[2];
        }
      }
      return pixels;
    };
    expect(
      classifySameTokenRasterization(
        make(16, [120, 120, 120]),
        make(24, [25, 180, 95]),
        size,
        size,
        { x: 16, y: 20, w: 20, h: 12 },
        0,
        undefined,
        true,
      ),
    ).toBeUndefined();
  });

  it("大きなベタ面の色相置換は形状が同じでも孤立成分の raster 差として扱わない", () => {
    // 小さい線画アイコンでは core が残らず、被覆差で支配色そのものが
    // 変わって見えることがある。一方、20px 級のベタ面は core 色を直接
    // 読めるため、同じ形でも灰→緑の置換を raster 差へ逃がす根拠が無い。
    const size = 48;
    const make = (color: readonly number[]): Uint8ClampedArray => {
      const pixels = new Uint8ClampedArray(size * size * 4);
      for (let pixel = 0; pixel < size * size; pixel++) {
        const offset = pixel * 4;
        pixels[offset] = 255;
        pixels[offset + 1] = 255;
        pixels[offset + 2] = 255;
        pixels[offset + 3] = 255;
      }
      for (let y = 14; y < 34; y++) {
        for (let x = 14; x < 34; x++) {
          const offset = (y * size + x) * 4;
          pixels[offset] = color[0];
          pixels[offset + 1] = color[1];
          pixels[offset + 2] = color[2];
        }
      }
      return pixels;
    };
    expect(
      classifySameTokenRasterization(
        make([220, 220, 220]),
        make([25, 180, 95]),
        size,
        size,
        { x: 14, y: 14, w: 20, h: 20 },
        0,
        undefined,
        true,
      ),
    ).toBeUndefined();
  });

  it("rasterizationTolerance 未指定では緩和段を走らせない", () => {
    // 緩和段の証明は診断 issue を伴うため、既定比較で動くと「証明は立つが
    // 救済しない」診断だけ増えて既定の合否契約を変えてしまう。
    const design = thinStems([10, 14, 19], 51);
    const screenshot = thinStems([10, 14, 19], 120);
    expect(
      classifySameTokenRasterization(design, screenshot, THIN, THIN, THIN_BBOX, 0.3),
    ).toBeUndefined();
  });
});

const canvas = (size: number, fill: readonly number[]): Uint8ClampedArray => {
  const pixels = new Uint8ClampedArray(size * size * 4);
  for (let pixel = 0; pixel < size * size; pixel++) {
    const offset = pixel * 4;
    pixels[offset] = fill[0];
    pixels[offset + 1] = fill[1];
    pixels[offset + 2] = fill[2];
    pixels[offset + 3] = 255;
  }
  return pixels;
};

const paint = (
  pixels: Uint8ClampedArray,
  size: number,
  x: number,
  y: number,
  color: readonly number[],
): void => {
  const offset = (y * size + x) * 4;
  pixels[offset] = color[0];
  pixels[offset + 1] = color[1];
  pixels[offset + 2] = color[2];
};

describe("resolveMatchingBackground", () => {
  const SIZE = 12;
  const WINDOW = { left: 0, top: 0, right: SIZE, bottom: SIZE };

  it("縁リングを前景画素が埋めても窓全体の支配色を背景に使う", () => {
    // 実測パターン: 密な日本語グリフ帯はリングまでストロークが食い込み、
    // 縁だけの支配被覆が3割を切る。窓全体では背景が4割以上を占める。
    const design = canvas(SIZE, [250, 252, 250]);
    const screenshot = canvas(SIZE, [250, 252, 250]);
    for (let y = 0; y < SIZE; y++) {
      for (const x of [0, SIZE - 1]) {
        paint(design, SIZE, x, y, [51, 51, 51]);
        paint(screenshot, SIZE, x, y, [51, 51, 51]);
      }
    }
    for (let x = 1; x < SIZE - 1; x++) {
      paint(design, SIZE, x, 0, [51, 51, 51]);
      paint(screenshot, SIZE, x, 0, [51, 51, 51]);
    }
    for (let x = 1; x < 7; x++) {
      paint(design, SIZE, x, SIZE - 1, [51, 51, 51]);
      paint(screenshot, SIZE, x, SIZE - 1, [51, 51, 51]);
    }
    expect(resolveMatchingBackground(design, screenshot, SIZE, WINDOW)).toEqual([250, 252, 250]);
  });

  it("同トークン勾配の補間差 (±3ch) は一致扱いにする", () => {
    // white->#EFF8F2 系のグラデーションは実装側が勾配スパンを動的に変える
    // ため、同じトークンでも支配色が±3-4chずれる。実害になるかは画素値差ではなく知覚差で見る。
    const design = canvas(SIZE, [249, 252, 249]);
    const screenshot = canvas(SIZE, [246, 251, 248]);
    expect(resolveMatchingBackground(design, screenshot, SIZE, WINDOW)).toEqual([249, 252, 249]);
  });

  it("知覚差のある実トークン差 (Δ5ch) は拒否する", () => {
    // 明るい色の Δ5ch は ΔE2000 2 未満に収まることがあり、画素値の差だけでは
    // 実害と丸め誤差を分けられない。暗い無彩色では同じ Δ5ch が知覚閾値を越える。
    const design = canvas(SIZE, [50, 50, 50]);
    const screenshot = canvas(SIZE, [45, 50, 50]);
    expect(resolveMatchingBackground(design, screenshot, SIZE, WINDOW)).toBeUndefined();
  });
});

describe("foregroundExtreme", () => {
  const SIZE = 8;
  const WINDOW = { left: 0, top: 0, right: SIZE, bottom: SIZE };

  it("最深画素が散在する窓は最深3点の平均を返す", () => {
    // 1px未満の細ストロークは最深画素もトークン色へ届かず、単一極値は
    // ばらつく。最深3点の平均で描画被覆差を吸収する。
    const pixels = canvas(SIZE, [255, 255, 255]);
    paint(pixels, SIZE, 2, 2, [120, 120, 120]);
    paint(pixels, SIZE, 3, 3, [130, 130, 130]);
    paint(pixels, SIZE, 4, 2, [140, 140, 140]);
    const estimate = foregroundExtreme(pixels, SIZE, WINDOW, [255, 255, 255]);
    expect(estimate).toEqual([130, 130, 130]);
  });

  it("コントラスト不足の窓は前景なしを返す", () => {
    const pixels = canvas(SIZE, [250, 250, 250]);
    expect(foregroundExtreme(pixels, SIZE, WINDOW, [255, 255, 255])).toBeUndefined();
  });
});

describe("estimateContentOffset", () => {
  const SIZE = 20;
  const WINDOW = { left: 0, top: 0, right: SIZE, bottom: SIZE };
  const BG = [255, 255, 255];
  const FG = [40, 40, 40];
  // 周期性の無い L 字 + 点。周期形状だと相関ピークが複数立って移動量が一意に決まらない。
  const STROKES: readonly (readonly [number, number])[] = [
    ...Array.from({ length: 7 }, (_, i) => [7, 6 + i] as const),
    ...Array.from({ length: 5 }, (_, i) => [8 + i, 12] as const),
    [11, 7],
  ];
  const draw = (dx: number, dy: number, edge?: number): Uint8ClampedArray => {
    const pixels = canvas(SIZE, BG);
    for (const [x, y] of STROKES) {
      paint(pixels, SIZE, x + dx, y + dy, FG);
      if (edge !== undefined) paint(pixels, SIZE, x + dx + 1, y + dy, [edge, edge, edge]);
    }
    return pixels;
  };

  it("縁の被覆差だけなら移動ゼロを返す", () => {
    const offset = estimateContentOffset(draw(0, 0), draw(0, 0, 160), SIZE, WINDOW, BG, FG, FG);
    expect(offset).toBeDefined();
    expect(Math.abs(offset?.dx ?? 99)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(offset?.dy ?? 99)).toBeLessThanOrEqual(0.5);
  });

  it("内容物が丸ごと動いた量を返す", () => {
    const offset = estimateContentOffset(draw(0, 0), draw(3, -2), SIZE, WINDOW, BG, FG, FG);
    expect(offset?.dx).toBeCloseTo(3, 0);
    expect(offset?.dy).toBeCloseTo(-2, 0);
    expect(offset?.peak).toBeGreaterThan(0.9);
  });

  it("前景の無い窓は推定しない", () => {
    expect(
      estimateContentOffset(canvas(SIZE, BG), canvas(SIZE, BG), SIZE, WINDOW, BG, FG, FG),
    ).toBeUndefined();
  });

  it("探索端を越えるずれは下限として clipped を付ける", () => {
    const offset = estimateContentOffset(draw(0, 0), draw(5, 0), SIZE, WINDOW, BG, FG, FG);
    expect(offset?.dx).toBeCloseTo(4, 0);
    expect(offset?.clippedX).toBe(true);
    expect(offset?.clippedY).toBeUndefined();
  });

  it("周期コンテンツのエイリアスは曖昧として扱う", () => {
    // 周期5の縦帯を真値+7で動かすと +2 の内側エイリアスが argmax になり、
    // -3 の別極大がほぼ同じ強さで残る。
    const bars = (dx: number): Uint8ClampedArray => {
      const pixels = canvas(SIZE, BG);
      for (let b = 0; b < 3; b++) {
        for (let y = 4; y < 16; y++) paint(pixels, SIZE, 3 + b * 5 + dx, y, FG);
      }
      return pixels;
    };
    const offset = estimateContentOffset(bars(0), bars(7), SIZE, WINDOW, BG, FG, FG);
    expect(offset?.ambiguous).toBe(true);
  });

  it("探索幅の外に対が逃げた周期コンテンツも曖昧として扱う", () => {
    // 周期9では真値+12のエイリアス対が窓外に逃げて別極大が無いが、
    // design 同士の自己相関で周期自体を検出する。
    const BIG = 30;
    const bigWindow = { left: 0, top: 0, right: BIG, bottom: BIG };
    const bars = (dx: number): Uint8ClampedArray => {
      const pixels = canvas(BIG, BG);
      for (let b = 0; b < 3; b++) {
        for (let y = 8; y < 22; y++) paint(pixels, BIG, 4 + b * 9 + dx, y, FG);
      }
      return pixels;
    };
    const offset = estimateContentOffset(bars(0), bars(12), BIG, bigWindow, BG, FG, FG);
    expect(offset?.ambiguous).toBe(true);
  });

  it("確度閾値 (0.8) 直下の生ピークを丸めずに残す", () => {
    // design: 1px の横棒。shot: 同じ棒を +2px 動かし、相関を削ぐ淡い帯を足す。
    // 帯の濃さで生ピークを 0.798 に調整してある。旧実装は 2 桁に丸めて 0.8 と
    // 報告し、報告側の確度閾値を下からすり抜けていた。
    const dim = [66, 66, 66];
    const design = canvas(SIZE, BG);
    for (let x = 2; x < 18; x++) paint(design, SIZE, x, 6, FG);
    const shot = canvas(SIZE, BG);
    for (let x = 2; x < 18; x++) paint(shot, SIZE, x, 8, FG);
    for (let x = 2; x < 13; x++) paint(shot, SIZE, x, 14, dim);
    const offset = estimateContentOffset(design, shot, SIZE, WINDOW, BG, FG, FG);
    expect(offset).toBeDefined();
    // 生値が 0.8 未満であること自体がこの検証の本体。丸めると 0.8 になる帯の
    // 中央にいることを固定する。
    expect(offset?.peak).toBeGreaterThan(0.795);
    expect(offset?.peak).toBeLessThan(0.8);
    expect(offset?.dy).toBeCloseTo(2, 0);
  });

  it("孤立点 1 つずつの一致から確定ずれを作らない", () => {
    // 2 画像に各 1 点のインクがあるだけだと、その点が並んだ候補で ncc=1 が
    // 立つ。組数は背景の一致で稼げるため、インクを含む組の数で有意さを判定する。
    const design = canvas(SIZE, BG);
    paint(design, SIZE, 10, 10, FG);
    const shot = canvas(SIZE, BG);
    paint(shot, SIZE, 14, 10, FG);
    expect(estimateContentOffset(design, shot, SIZE, WINDOW, BG, FG, FG)).toBeUndefined();
  });

  it("周期帯の密な窓と同じ入力でも、無視領域付きの大窓は周期検証不能として曖昧にする", () => {
    // FFT は ignoreMask を 0 のインクとして正規化に数え込むため、直接計算と
    // 値が一致しない。周期検証を省いた確定ずれは主張できないので、理由付き
    // の曖昧として残す。
    const BIG = 200;
    const bigWindow = { left: 0, top: 0, right: BIG, bottom: BIG };
    const bars = (dx: number): Uint8ClampedArray => {
      const pixels = canvas(BIG, BG);
      for (let x = 3; x < BIG; x += 7) {
        for (let y = 40; y < 160; y++) paint(pixels, BIG, x + dx, y, FG);
      }
      return pixels;
    };
    const ignoreMask = new Uint8Array(BIG * BIG);
    for (let y = 0; y < BIG; y++) {
      for (let x = 0; x < BIG / 2; x++) ignoreMask[y * BIG + x] = 1;
    }
    const offset = estimateContentOffset(bars(0), bars(12), BIG, bigWindow, BG, FG, FG, ignoreMask);
    expect(offset?.ambiguous).toBe(true);
    expect(offset?.periodicityUnchecked).toBe("fft-masked-window");
  });

  it("無視領域付きの非周期大窓も周期検証不能として曖昧にする", () => {
    // 旧実装はこの窓で周期なしと断定し、確度 1.0 の確定ずれを返していた。
    // マスクを尊重する周期検証は大窓では実行できないため、断定を許さない。
    const BIG = 200;
    const bigWindow = { left: 0, top: 0, right: BIG, bottom: BIG };
    const strokes: readonly (readonly [number, number])[] = [
      ...Array.from({ length: 60 }, (_, i) => [120, 60 + i] as const),
      ...Array.from({ length: 40 }, (_, i) => [120 + i, 120] as const),
      [170, 65],
    ];
    const draw = (dy: number): Uint8ClampedArray => {
      const pixels = canvas(BIG, BG);
      for (const [x, y] of strokes) paint(pixels, BIG, x, y + dy, FG);
      return pixels;
    };
    const ignoreMask = new Uint8Array(BIG * BIG);
    for (let y = 0; y < BIG; y++) {
      for (let x = 0; x < 66; x++) ignoreMask[y * BIG + x] = 1;
    }
    const offset = estimateContentOffset(draw(0), draw(2), BIG, bigWindow, BG, FG, FG, ignoreMask);
    expect(offset?.ambiguous).toBe(true);
    expect(offset?.periodicityUnchecked).toBe("fft-masked-window");
  });

  // セル上限を越える最小級の窓 (2731×1366) は correlate の全 lag 走査に数秒
  // かかる。既定の 5 秒では落ちるため、この検証だけ明示的に延ばす。
  // coverage 計測下では更に遅くなり、CI 実行の実測は 35 秒超 (同条件の
  // ローカル実測は 22 秒) に届くため、30 秒では CI だけで落ちる。
  it("周期走査を諦めた超巨大窓は周期なしと断定しない", { timeout: 60_000 }, () => {
    // 周期7の帯を 12px 動かすと -2 の窓内エイリアスが唯一の argmax になる。
    // 真のずれは 12 (または周期の剰余) だが、旧実装は FFT セル上限で全 NaN 面
    // を「周期なし」と解釈し、-2 を確定ずれとして報告した。
    const BIG_W = 2731;
    const BIG_H = 1366;
    const bigWindow = { left: 0, top: 0, right: BIG_W, bottom: BIG_H };
    const rectCanvas = (width: number, height: number): Uint8ClampedArray => {
      const pixels = new Uint8ClampedArray(width * height * 4);
      for (let offset = 0; offset < pixels.length; offset += 4) {
        pixels[offset] = BG[0];
        pixels[offset + 1] = BG[1];
        pixels[offset + 2] = BG[2];
        pixels[offset + 3] = 255;
      }
      return pixels;
    };
    const bars = (dx: number): Uint8ClampedArray => {
      const pixels = rectCanvas(BIG_W, BIG_H);
      for (let x = 3; x < BIG_W - 40; x += 7) {
        for (let y = 600; y < 700; y++) paint(pixels, BIG_W, x + dx, y, FG);
      }
      return pixels;
    };
    const offset = estimateContentOffset(bars(0), bars(12), BIG_W, bigWindow, BG, FG, FG);
    // エイリアスそのものは測れている。確定できない理由だけを付ける。
    expect(offset?.dx).toBeCloseTo(-2, 0);
    expect(offset?.ambiguous).toBe(true);
    expect(offset?.periodicityUnchecked).toBe("fft-window-too-large");
  });
});
