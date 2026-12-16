import { describe, expect, it } from "vitest";

import { classifyTextureResampling } from "./texture-resampling.js";

const SIZE = 40;

// 決定的な擬似写真領域。連続階調のまま高周波を含むパッチを作る。
const noiseField = (seed: number): Uint8ClampedArray => {
  const pixels = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const hash = Math.abs(Math.sin(seed * 12.9898 + x * 78.233 + y * 37.719) * 43758.5453) % 1;
      const smooth = Math.sin((x + seed) * 0.35) * 40 + Math.cos((y - seed) * 0.3) * 40;
      const value = Math.max(0, Math.min(255, 128 + smooth + hash * 90 - 45));
      const offset = (y * SIZE + x) * 4;
      pixels[offset] = value;
      pixels[offset + 1] = Math.max(0, Math.min(255, value + smooth * 0.3));
      pixels[offset + 2] = Math.max(0, Math.min(255, value - smooth * 0.2));
      pixels[offset + 3] = 255;
    }
  }
  return pixels;
};

// 隣接画素との線形混合。別スケーラのサブピクセルリサンプルで起きる
// 「構造は同一・画素値だけずれる」差分を近似する。
const resample = (src: Uint8ClampedArray, fraction: number): Uint8ClampedArray => {
  const out = new Uint8ClampedArray(src);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const next = Math.min(SIZE - 1, x + 1);
      for (let channel = 0; channel < 3; channel++) {
        const a = src[(y * SIZE + x) * 4 + channel];
        const b = src[(y * SIZE + next) * 4 + channel];
        out[(y * SIZE + x) * 4 + channel] = a * (1 - fraction) + b * fraction;
      }
    }
  }
  return out;
};

const flat = (value: number): Uint8ClampedArray => {
  const pixels = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let pixel = 0; pixel < SIZE * SIZE; pixel++) {
    const offset = pixel * 4;
    pixels[offset] = value;
    pixels[offset + 1] = value;
    pixels[offset + 2] = value;
    pixels[offset + 3] = 255;
  }
  return pixels;
};

const paintAxisPixel = (
  pixels: Uint8ClampedArray,
  x: number,
  y: number,
  background: readonly [number, number, number],
  foreground: readonly [number, number, number],
  alpha: number,
): void => {
  const offset = (y * SIZE + x) * 4;
  for (let channel = 0; channel < 3; channel++) {
    pixels[offset + channel] =
      background[channel] + (foreground[channel] - background[channel]) * alpha;
  }
};

const multiAxisLineArt = (foreground: readonly [number, number, number]): Uint8ClampedArray => {
  const pixels = flat(255);
  const background = [235, 248, 240] as const;
  const accent = [204, 84, 79] as const;
  for (let index = 0; index < SIZE * SIZE; index++) {
    const offset = index * 4;
    pixels[offset] = background[0];
    pixels[offset + 1] = background[1];
    pixels[offset + 2] = background[2];
  }
  const edgeAlphas = [0.2, 0.55, 1, 0.55, 0.2] as const;
  for (let x0 = 6; x0 < 26; x0 += 7) {
    const jitter = Math.sin(x0 * 1.73) * 0.045;
    for (let y = 7; y < 33; y++) {
      for (let offset = 0; offset < edgeAlphas.length; offset++) {
        paintAxisPixel(
          pixels,
          x0 + offset,
          y,
          background,
          foreground,
          Math.max(0, Math.min(1, edgeAlphas[offset] + jitter)),
        );
      }
    }
  }
  for (let y = 8; y < 32; y++) {
    for (let x = 32; x < 36; x++) {
      paintAxisPixel(pixels, x, y, background, accent, x === 32 || x === 35 ? 0.55 : 1);
    }
  }
  return pixels;
};

const BBOX = { x: 6, y: 6, w: 16, h: 16 };
const classify = (a: Uint8ClampedArray, b: Uint8ClampedArray) =>
  classifyTextureResampling(a, b, SIZE, SIZE, BBOX);

describe("classifyTextureResampling", () => {
  it("同一コンテンツのリサンプル差を texture-resampling として分類する", () => {
    const design = noiseField(3);
    const screenshot = resample(design, 0.5);
    expect(classify(design, screenshot)).toMatchObject({
      classification: "texture-resampling",
    });
  });

  it("片側が写真様でない領域を扱わない", () => {
    expect(classify(noiseField(3), flat(240))).toBeUndefined();
  });

  it("構造が保たれない別コンテンツを扱わない", () => {
    // 別シードのノイズは両側とも写真様だが構造が一致しない。
    expect(classify(noiseField(3), noiseField(17))).toBeUndefined();
  });

  it("差分ゼロの領域を扱わない", () => {
    const design = noiseField(3);
    expect(classify(design, design)).toBeUndefined();
  });

  it("差分片が小さくても周囲の写真様文脈があればリサンプル差を分類する", () => {
    // Gate1 の写真縁は 1〜7px の断片に割れる。6px halo では窓が 24px へ
    // 届かず、同じ写真のリサンプル差が証明以前に弾かれる (designdiff#376)。
    const design = noiseField(3);
    const screenshot = resample(design, 0.5);
    expect(
      classifyTextureResampling(design, screenshot, SIZE, SIZE, { x: 12, y: 12, w: 6, h: 6 }),
    ).toMatchObject({ classification: "texture-resampling" });
  });

  it("写真片の周囲に平坦面が混ざる時は小さい文脈窓でも証明する", () => {
    // 角丸写真の縁では、大きな halo ほど外側の平坦背景が入り、写真様判定が
    // 薄まる。証明は固定の大窓だけでなく、写真片が支配する小さい窓でも試す (designdiff#376)。
    const design = noiseField(3);
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        if (x >= 8 && x < 32 && y >= 8 && y < 32) continue;
        const offset = (y * SIZE + x) * 4;
        design[offset] = 246;
        design[offset + 1] = 251;
        design[offset + 2] = 248;
      }
    }
    const screenshot = resample(design, 0.5);
    expect(
      classifyTextureResampling(design, screenshot, SIZE, SIZE, { x: 14, y: 14, w: 4, h: 4 }),
    ).toMatchObject({ classification: "texture-resampling" });
  });

  it("小さい写真片では強い写真性があれば24px未満の窓でも証明する", () => {
    // 角丸写真の角は 24px 窓へ広げると平坦背景が主体になり、写真様判定が
    // 逆に落ちる。小窓でも連続階調の占有率が強ければ、線画と区別できる (designdiff#376)。
    const design = noiseField(3);
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        if (x >= 14 && x < 26 && y >= 14 && y < 26) continue;
        const offset = (y * SIZE + x) * 4;
        design[offset] = 246;
        design[offset + 1] = 251;
        design[offset + 2] = 248;
      }
    }
    const screenshot = resample(design, 0.5);
    expect(
      classifyTextureResampling(design, screenshot, SIZE, SIZE, { x: 18, y: 18, w: 3, h: 3 }),
    ).toMatchObject({ classification: "texture-resampling" });
  });

  it("写真性のある窓へ見えても単なる線画の色置換はリサンプル差にしない", () => {
    // 複数トークンの線画では色域が一次元へ潰れず、色数と PCA だけでは
    // 写真と誤認できる。それでも AA の局所は少数色の再利用が支配し、
    // 連続階調写真のように画素ごとの色へ広がらない (designdiff#376)。
    const design = multiAxisLineArt([45, 143, 94]);
    const screenshot = multiAxisLineArt([59, 167, 118]);
    expect(
      classifyTextureResampling(design, screenshot, SIZE, SIZE, { x: 6, y: 7, w: 24, h: 26 }),
    ).toBeUndefined();
  });

  it("近くに写真があってもベタ線の幅差を写真リサンプルへ混ぜない", () => {
    // 窓全体の写真性だけで証明すると、写真に近い赤枠の線幅追加まで
    // 「写真の滲み」として消える。実際に変わった画素の局所が連続階調かを
    // 見ないと、linewidth の実害を取りこぼす (designdiff#376)。
    const design = flat(255);
    const noise = noiseField(3);
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < 20; x++) {
        const offset = (y * SIZE + x) * 4;
        for (let channel = 0; channel < 4; channel++) {
          design[offset + channel] = noise[offset + channel];
        }
      }
    }
    const screenshot = Uint8ClampedArray.from(design);
    for (const [pixels, widthPx] of [
      [design, 1],
      [screenshot, 2],
    ] as const) {
      for (let y = 8; y < 32; y++) {
        for (let x = 24; x < 24 + widthPx; x++) {
          const offset = (y * SIZE + x) * 4;
          pixels[offset] = 220;
          pixels[offset + 1] = 40;
          pixels[offset + 2] = 40;
        }
      }
    }
    expect(
      classifyTextureResampling(design, screenshot, SIZE, SIZE, { x: 24, y: 8, w: 2, h: 24 }),
    ).toBeUndefined();
  });
});
