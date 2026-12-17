import type { StructuralAssessment } from "../type.js";

const WINDOW_SIZE = 8;
const C1 = (0.01 * 255) ** 2;
const C2 = (0.03 * 255) ** 2;

const toLuminanceRegion = (
  pixels: Uint8ClampedArray,
  width: number,
  region: SsimRegion,
): Float64Array => {
  const luminance = new Float64Array(region.w * region.h);

  // 大きな画像の小さい窓を測るたびに全画素分の配列へ展開すると、
  // 領域数に比例して画像全体を何度も走ることになる。SSIM の窓は
  // 対象領域の外を読まないので、最初から領域分だけへ落とす。
  for (let y = 0; y < region.h; y += 1) {
    for (let x = 0; x < region.w; x += 1) {
      const rgbaIndex = ((region.y + y) * width + region.x + x) * 4;
      luminance[y * region.w + x] =
        0.299 * pixels[rgbaIndex] + 0.587 * pixels[rgbaIndex + 1] + 0.114 * pixels[rgbaIndex + 2];
    }
  }

  return luminance;
};

const cropIgnoreMask = (
  ignoreMask: Uint8Array | undefined,
  width: number,
  height: number,
  region: SsimRegion,
): Uint8Array | undefined => {
  if (ignoreMask === undefined) return undefined;
  if (region.x === 0 && region.y === 0 && region.w === width && region.h === height) {
    return ignoreMask;
  }
  const cropped = new Uint8Array(region.w * region.h);
  for (let y = 0; y < region.h; y += 1) {
    for (let x = 0; x < region.w; x += 1) {
      cropped[y * region.w + x] = ignoreMask[(region.y + y) * width + region.x + x];
    }
  }
  return cropped;
};

export const computeWholeImageStructure = (
  imgA: Uint8ClampedArray,
  imgB: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: SsimRegion = { x: 0, y: 0, w: width, h: height },
  ignoreMask?: Uint8Array,
): StructuralAssessment => {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    imgA.length !== width * height * 4 ||
    imgB.length !== width * height * 4
  ) {
    throw new Error(
      "Structural assessment requires positive image dimensions and complete RGBA buffers",
    );
  }
  if (ignoreMask !== undefined && ignoreMask.length !== width * height) {
    throw new Error("ignoreMask length must equal width * height");
  }
  if (![bbox.x, bbox.y, bbox.w, bbox.h].every(Number.isFinite) || bbox.w < 0 || bbox.h < 0) {
    throw new Error("Structural assessment bounds must be finite and nonnegative in size");
  }
  const region = clampRegion(bbox, width, height);
  const luminanceA = toLuminanceRegion(imgA, width, region);
  const luminanceB = toLuminanceRegion(imgB, width, region);
  const regionIgnoreMask = cropIgnoreMask(ignoreMask, width, height, region);
  let weightedSum = 0;
  let evaluatedPixelCount = 0;
  for (let y = region.y; y < region.y + region.h; y += WINDOW_SIZE) {
    for (let x = region.x; x < region.x + region.w; x += WINDOW_SIZE) {
      const stats = computeWindowStats(
        luminanceA,
        luminanceB,
        region.w,
        x - region.x,
        y - region.y,
        Math.min(WINDOW_SIZE, region.x + region.w - x),
        Math.min(WINDOW_SIZE, region.y + region.h - y),
        regionIgnoreMask,
      );
      // 局所差分の領域だけで再正規化せず、測定した全画素を一度ずつ重みに使う。
      // SSIM の輝度平均項を除き、背景色の差は既存の色差ゲートへ残す。
      const contrastStructure =
        (2 * stats.covariance + C2) / (stats.varianceA + stats.varianceB + C2);
      weightedSum += Math.max(0, Math.min(1, contrastStructure)) * stats.sampleCount;
      evaluatedPixelCount += stats.sampleCount;
    }
  }
  const score = evaluatedPixelCount === 0 ? null : weightedSum / evaluatedPixelCount;
  const verdict =
    score === null
      ? "inconclusive"
      : score >= 0.95
        ? "pass"
        : score < 0.8
          ? "fail"
          : "inconclusive";
  return {
    metric: "ssim-contrast-structure-area-v1",
    score,
    evaluatedPixelCount,
    excludedPixelCount: width * height - evaluatedPixelCount,
    passThreshold: 0.95,
    failThreshold: 0.8,
    verdict,
    rationale:
      score === null
        ? "No pixels were evaluated; structural similarity is unknown."
        : "Area-weighted contrast and structure over disjoint 8x8 windows. Uniform luminance shifts are excluded; contrast changes remain. Local issues and the aggregate gate remain independent.",
  };
};

const computeWindowStats = (
  luminanceA: Float64Array,
  luminanceB: Float64Array,
  width: number,
  startX: number,
  startY: number,
  windowWidth: number,
  windowHeight: number,
  ignoreMask?: Uint8Array,
): {
  meanA: number;
  meanB: number;
  varianceA: number;
  varianceB: number;
  covariance: number;
  sampleCount: number;
} => {
  let sampleCount = 0;
  let sumA = 0;
  let sumB = 0;

  for (let offsetY = 0; offsetY < windowHeight; offsetY++) {
    for (let offsetX = 0; offsetX < windowWidth; offsetX++) {
      const index = (startY + offsetY) * width + startX + offsetX;
      if (ignoreMask?.[index] === 1) continue;
      sumA += luminanceA[index];
      sumB += luminanceB[index];
      sampleCount += 1;
    }
  }

  if (sampleCount === 0) {
    return {
      meanA: 0,
      meanB: 0,
      varianceA: 0,
      varianceB: 0,
      covariance: 0,
      sampleCount: 0,
    };
  }

  const meanA = sumA / sampleCount;
  const meanB = sumB / sampleCount;
  let varianceAccumulatorA = 0;
  let varianceAccumulatorB = 0;
  let covarianceAccumulator = 0;

  for (let offsetY = 0; offsetY < windowHeight; offsetY++) {
    for (let offsetX = 0; offsetX < windowWidth; offsetX++) {
      const index = (startY + offsetY) * width + startX + offsetX;
      if (ignoreMask?.[index] === 1) continue;
      const centeredA = luminanceA[index] - meanA;
      const centeredB = luminanceB[index] - meanB;
      varianceAccumulatorA += centeredA * centeredA;
      varianceAccumulatorB += centeredB * centeredB;
      covarianceAccumulator += centeredA * centeredB;
    }
  }

  return {
    meanA,
    meanB,
    varianceA: varianceAccumulatorA / sampleCount,
    varianceB: varianceAccumulatorB / sampleCount,
    covariance: covarianceAccumulator / sampleCount,
    sampleCount,
  };
};

const computeWindowSsim = (stats: ReturnType<typeof computeWindowStats>): number => {
  const numerator = (2 * stats.meanA * stats.meanB + C1) * (2 * stats.covariance + C2);
  const denominator =
    (stats.meanA ** 2 + stats.meanB ** 2 + C1) * (stats.varianceA + stats.varianceB + C2);

  if (denominator === 0) {
    return 1;
  }

  return numerator / denominator;
};

export interface SsimRegion {
  x: number;
  y: number;
  w: number;
  h: number;
}

const clampRegion = (region: SsimRegion, width: number, height: number): SsimRegion => {
  const startX = Math.min(Math.max(0, Math.floor(region.x)), width);
  const startY = Math.min(Math.max(0, Math.floor(region.y)), height);
  const endX = Math.min(width, Math.max(startX, Math.ceil(region.x + region.w)));
  const endY = Math.min(height, Math.max(startY, Math.ceil(region.y + region.h)));

  return {
    x: startX,
    y: startY,
    w: Math.max(0, endX - startX),
    h: Math.max(0, endY - startY),
  };
};

export const computeSsimForRegion = (
  imgA: Uint8ClampedArray,
  imgB: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: SsimRegion,
  ignoreMask?: Uint8Array,
): number => {
  if (imgA.length !== width * height * 4 || imgB.length !== width * height * 4) {
    throw new Error("Image data length must equal width * height * 4");
  }
  if (ignoreMask !== undefined && ignoreMask.length !== width * height) {
    throw new Error("ignoreMask length must equal width * height");
  }

  const region = clampRegion(bbox, width, height);
  if (region.w === 0 || region.h === 0) {
    return 1;
  }

  const luminanceA = toLuminanceRegion(imgA, width, region);
  const luminanceB = toLuminanceRegion(imgB, width, region);
  const regionIgnoreMask = cropIgnoreMask(ignoreMask, width, height, region);
  // 加重平均が要るのは対象領域の中に実際の除外画素がある時だけ。
  // capture-shift の真空帯のような遠い mask まで反応すると、端数窓の重みが
  // 対象と無関係に変わり、写真リサンプル証明の構造値だけが沈む。
  let hasIgnoredPixelInRegion = false;
  if (ignoreMask !== undefined) {
    for (let y = region.y; y < region.y + region.h && !hasIgnoredPixelInRegion; y += 1) {
      for (let x = region.x; x < region.x + region.w; x += 1) {
        if (ignoreMask[y * width + x] === 1) {
          hasIgnoredPixelInRegion = true;
          break;
        }
      }
    }
  }
  const useMaskedWindowWeighting = ignoreMask !== undefined && hasIgnoredPixelInRegion;
  let ssimSum = 0;
  let windowCount = 0;
  let sampleCount = 0;

  // 窓は 8x8 のボックスで固定する。ガウス窓へ変えると、判定の基準が
  // これまでの記録と繋がらなくなる。
  // ΔE2000 と Hausdorff は別の信号として signal/ 配下に実装済みで、
  // diff-report-builder が SSIM と併用する。ここで扱わないだけ。
  for (let startY = region.y; startY < region.y + region.h; startY += WINDOW_SIZE) {
    const windowHeight = Math.min(WINDOW_SIZE, region.y + region.h - startY);

    for (let startX = region.x; startX < region.x + region.w; startX += WINDOW_SIZE) {
      const windowWidth = Math.min(WINDOW_SIZE, region.x + region.w - startX);
      const stats = computeWindowStats(
        luminanceA,
        luminanceB,
        region.w,
        startX - region.x,
        startY - region.y,
        windowWidth,
        windowHeight,
        regionIgnoreMask,
      );
      if (stats.sampleCount === 0) continue;
      const windowSsim = computeWindowSsim(stats);
      if (!useMaskedWindowWeighting) {
        // mask が無い比較は従来の窓単位平均を維持する。端数窓を画素数で軽くすると、
        // 既存fixtureの構造スコアと0.95判定境界がこの機能と無関係に変わるため。
        ssimSum += windowSsim;
        windowCount += 1;
      } else {
        // mask 内の画素を除いた窓は、有効画素が少ないほど寄与も小さくする。
        ssimSum += windowSsim * stats.sampleCount;
        sampleCount += stats.sampleCount;
      }
    }
  }

  const divisor = useMaskedWindowWeighting ? sampleCount : windowCount;
  if (divisor === 0) {
    return 1;
  }

  const averageSsim = ssimSum / divisor;
  return Math.min(1, Math.max(0, averageSsim));
};

export const computeSsim = (
  imgA: Uint8ClampedArray,
  imgB: Uint8ClampedArray,
  width: number,
  height: number,
): number => {
  return computeSsimForRegion(imgA, imgB, width, height, { x: 0, y: 0, w: width, h: height });
};
