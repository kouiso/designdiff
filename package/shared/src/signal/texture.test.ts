import { describe, expect, it } from "vitest";

import { detectHighTextureRegion, measureTextureGradientScore } from "./texture.js";

function createSolidPixels(width: number, height: number, value: number): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(width * height * 4);

  for (let index = 0; index < width * height; index++) {
    const rgbaIndex = index * 4;
    pixels[rgbaIndex] = value;
    pixels[rgbaIndex + 1] = value;
    pixels[rgbaIndex + 2] = value;
    pixels[rgbaIndex + 3] = 255;
  }

  return pixels;
}

function createNoisePixels(width: number, height: number): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(width * height * 4);
  let seed = 17;

  for (let index = 0; index < width * height; index++) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const value = seed % 256;
    const rgbaIndex = index * 4;
    pixels[rgbaIndex] = value;
    pixels[rgbaIndex + 1] = value;
    pixels[rgbaIndex + 2] = value;
    pixels[rgbaIndex + 3] = 255;
  }

  return pixels;
}

function createHorizontalStripePixels(width: number, height: number): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    // 実際の文字帯は二値ではなく AA の中間色を持つ。硬い二値縞だけでは
    // 線画と写真の分離を検分できないため、縁へ階調を残す。
    const bandValues = [32, 88, 168, 224, 224, 168, 88, 32] as const;
    const value = bandValues[y % bandValues.length];

    for (let x = 0; x < width; x++) {
      const rgbaIndex = (y * width + x) * 4;
      pixels[rgbaIndex] = value;
      pixels[rgbaIndex + 1] = value;
      pixels[rgbaIndex + 2] = value;
      pixels[rgbaIndex + 3] = 255;
    }
  }

  return pixels;
}

function createSmoothPhotoWithEdgePixels(width: number, height: number): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const smooth =
        112 + Math.sin(x * 0.37) * 32 + Math.cos(y * 0.29) * 24 + Math.sin((x + y) * 0.11) * 18;
      const value = Math.max(0, Math.min(255, smooth + (y > height * 0.72 ? -95 : 0)));
      const rgbaIndex = (y * width + x) * 4;
      pixels[rgbaIndex] = value;
      pixels[rgbaIndex + 1] = Math.max(0, Math.min(255, value + Math.sin(x * 0.19) * 16));
      pixels[rgbaIndex + 2] = Math.max(0, Math.min(255, value - Math.cos(y * 0.23) * 14));
      pixels[rgbaIndex + 3] = 255;
    }
  }

  return pixels;
}

function createSmoothPhotoTonesPixels(width: number, height: number): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const first = Math.exp(-((x - 30) ** 2 + (y - 42) ** 2) / 1800);
      const second = Math.exp(-((x - 72) ** 2 + (y - 58) ** 2) / 2400);
      const rgbaIndex = (y * width + x) * 4;
      pixels[rgbaIndex] = Math.max(0, Math.min(255, 35 + first * 165 + second * 45));
      pixels[rgbaIndex + 1] = Math.max(0, Math.min(255, 28 + first * 105 + second * 72));
      pixels[rgbaIndex + 2] = Math.max(0, Math.min(255, 24 + first * 62 + second * 96));
      pixels[rgbaIndex + 3] = 255;
    }
  }

  return pixels;
}

function createGlyphEdgePixels(width: number, height: number): Uint8ClampedArray {
  const pixels = createSolidPixels(width, height, 51);

  const edgeValues = [110, 190, 255, 190, 110] as const;
  for (let x0 = 5; x0 < 95; x0 += 8) {
    for (let y = 0; y < height; y += 1) {
      for (let offset = 0; offset < edgeValues.length; offset += 1) {
        const x = x0 + offset;
        const rgbaIndex = (y * width + x) * 4;
        pixels[rgbaIndex] = edgeValues[offset];
        pixels[rgbaIndex + 1] = edgeValues[offset];
        pixels[rgbaIndex + 2] = edgeValues[offset];
      }
    }
  }
  for (let y0 = 5; y0 < 95; y0 += 8) {
    for (let x = 0; x < width; x += 1) {
      for (let offset = 0; offset < edgeValues.length; offset += 1) {
        const y = y0 + offset;
        const rgbaIndex = (y * width + x) * 4;
        const value = Math.max(pixels[rgbaIndex], edgeValues[offset]);
        pixels[rgbaIndex] = value;
        pixels[rgbaIndex + 1] = value;
        pixels[rgbaIndex + 2] = value;
      }
    }
  }

  return pixels;
}

function createColoredGlyphEdgePixels(width: number, height: number): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(width * height * 4);
  const background = [246, 251, 248] as const;
  const foreground = [45, 143, 94] as const;

  for (let index = 0; index < width * height; index++) {
    const rgbaIndex = index * 4;
    pixels[rgbaIndex] = background[0];
    pixels[rgbaIndex + 1] = background[1];
    pixels[rgbaIndex + 2] = background[2];
    pixels[rgbaIndex + 3] = 255;
  }

  const paint = (x: number, y: number, alpha: number): void => {
    const rgbaIndex = (y * width + x) * 4;
    for (let channel = 0; channel < 3; channel++) {
      pixels[rgbaIndex + channel] =
        background[channel] + (foreground[channel] - background[channel]) * alpha;
    }
  };
  const edgeAlphas = [0.2, 0.55, 1, 0.55, 0.2] as const;
  for (let x0 = 5; x0 < width - 5; x0 += 8) {
    const jitter = Math.sin(x0 * 1.73) * 0.045;
    for (let y = 0; y < height; y += 1) {
      for (let offset = 0; offset < edgeAlphas.length; offset += 1) {
        paint(x0 + offset, y, Math.max(0, Math.min(1, edgeAlphas[offset] + jitter)));
      }
    }
  }
  for (let y0 = 5; y0 < height - 5; y0 += 8) {
    const jitter = Math.cos(y0 * 1.31) * 0.04;
    for (let x = 0; x < width; x += 1) {
      for (let offset = 0; offset < edgeAlphas.length; offset += 1) {
        paint(x, y0 + offset, Math.max(0, Math.min(1, edgeAlphas[offset] + jitter)));
      }
    }
  }

  return pixels;
}

describe("detectHighTextureRegion", () => {
  it("solid-color region は textureScore が低く photo-like ではない", () => {
    const pixels = createSolidPixels(100, 100, 180);
    const result = detectHighTextureRegion(pixels, 100, 100, { x: 0, y: 0, w: 100, h: 100 });

    expect(result.textureScore).toBeLessThan(0.1);
    expect(result.isPhotoLike).toBe(false);
  });

  it("noise region は textureScore が高く photo-like になる", () => {
    const pixels = createNoisePixels(100, 100);
    const result = detectHighTextureRegion(pixels, 100, 100, { x: 0, y: 0, w: 100, h: 100 });

    expect(result.textureScore).toBeGreaterThan(0.8);
    expect(result.isPhotoLike).toBe(true);
  });

  it("勾配だけの採点は完全な測定の textureScore と一致する", () => {
    // 採点重みは写真性の色域証拠を使わない。省いた色統計が textureScore の
    // 値へ漏れると、重み付けが利用者向けの診断とずれるため一致を固定する。
    const pixels = createNoisePixels(100, 100);
    const bbox = { x: 0, y: 0, w: 100, h: 100 };

    expect(measureTextureGradientScore(pixels, 100, 100, bbox)).toBe(
      detectHighTextureRegion(pixels, 100, 100, bbox).textureScore,
    );
  });

  it("text-block-like stripe region は中間 texture だが photo-like にはならない", () => {
    const pixels = createHorizontalStripePixels(100, 100);
    const result = detectHighTextureRegion(pixels, 100, 100, { x: 0, y: 0, w: 100, h: 100 });

    expect(result.textureScore).toBeGreaterThan(0.15);
    expect(result.textureScore).toBeLessThan(0.6);
    expect(result.isPhotoLike).toBe(false);
  });

  it("強い境界を含む滑らかな写真領域を photo-like と判定する", () => {
    // 実写真の下端では、連続階調の被写体と写真端の強い水平縁が混ざる。
    // 方向偏りだけで全体を線画扱いすると、同一写真のリサンプル差を
    // texture-resampling で証明できない (designdiff#376)。
    const pixels = createSmoothPhotoWithEdgePixels(100, 100);
    const result = detectHighTextureRegion(pixels, 100, 100, { x: 0, y: 0, w: 100, h: 100 });

    expect(result.isPhotoLike).toBe(true);
  });

  it("強い明暗縁へ勾配が集中した UI 線画 AA を photo-like にしない", () => {
    // 文字やアイコン・罫線の AA も中程度勾配を持つが、勾配質量は強い明暗縁へ
    // 集中する。写真のぼけや陰影は中程度勾配が面として続くので分ける。
    const pixels = createGlyphEdgePixels(100, 100);
    const result = detectHighTextureRegion(pixels, 100, 100, { x: 0, y: 0, w: 100, h: 100 });

    expect(result.isPhotoLike).toBe(false);
  });

  it("単一 bg→fg 軸の色数が多い線画 AA を photo-like にしない", () => {
    // 実機の文字 AA は量子化色数だけ見ると写真に近づく。ただし色は
    // 背景と前景を結ぶ一次元の軸に乗り、写真の色域のように面へ広がらない (designdiff#376)。
    const pixels = createColoredGlyphEdgePixels(100, 100);
    const result = detectHighTextureRegion(pixels, 100, 100, { x: 0, y: 0, w: 100, h: 100 });

    expect(result.isPhotoLike).toBe(false);
  });

  it("勾配の弱い連続階調写真を色数の多さで photo-like と判定する", () => {
    // ぼけた写真では Sobel 勾配が 1 画素あたり小さく、縁の占有率だけでは
    // 線画と同じくらい低く出る。量子化しても色が面として連続する点が、
    // 少数色の AA 付き線画と分かれる証拠になる (designdiff#376)。
    const pixels = createSmoothPhotoTonesPixels(100, 100);
    const result = detectHighTextureRegion(pixels, 100, 100, { x: 0, y: 0, w: 100, h: 100 });

    expect(result.isPhotoLike).toBe(true);
  });
});
