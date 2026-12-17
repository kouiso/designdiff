import type { DiffBoundingBox } from "../type.js";

const SOBEL_MAX_MAGNITUDE = Math.sqrt(1020 ** 2 + 1020 ** 2);
const TEXTURE_MEAN_SCALE = 0.12;
const TEXTURE_VARIANCE_SCALE = 0.005;

const clamp01 = (value: number): number => {
  return Math.min(1, Math.max(0, value));
};

const toLuminance = (r: number, g: number, b: number): number => {
  return 0.299 * r + 0.587 * g + 0.114 * b;
};

const covariancePowerIteration = (covariance: number[][], seed: readonly number[]): number => {
  let vector = [...seed];
  for (let iteration = 0; iteration < 64; iteration += 1) {
    const current = vector;
    const next = [0, 1, 2].map(
      (row) =>
        covariance[row][0] * current[0] +
        covariance[row][1] * current[1] +
        covariance[row][2] * current[2],
    );
    const norm = Math.hypot(next[0], next[1], next[2]);
    if (norm <= 1e-12) return 0;
    vector = next.map((value) => value / norm);
  }
  const multiplied = [0, 1, 2].map(
    (row) =>
      covariance[row][0] * vector[0] +
      covariance[row][1] * vector[1] +
      covariance[row][2] * vector[2],
  );
  return Math.max(
    0,
    vector[0] * multiplied[0] + vector[1] * multiplied[1] + vector[2] * multiplied[2],
  );
};

const dominantCovarianceEigenvalue = (covariance: number[][]): number => {
  // 3x3 の実対称行列なので power iteration で十分収束する。初期値が
  // 主成分と直交すると収束しないため、色空間の明度軸と反対色軸の両方から
  // 試して最大の Rayleigh quotient を取る。Jacobi 回転の実装をここへ
  // 持ち込むと、主成分の推定誤差がそのまま写真/線画の色域判定へ出る。
  let dominant = 0;
  for (const seed of [
    [1, 1, 1],
    [1, -1, 1],
    [1, 0, -1],
  ] as const) {
    dominant = Math.max(dominant, covariancePowerIteration(covariance, seed));
  }
  return dominant;
};

const clampBbox = (
  width: number,
  height: number,
  bbox: DiffBoundingBox,
): { startX: number; startY: number; endX: number; endY: number } => {
  const startX = Math.min(width, Math.max(0, Math.floor(bbox.x)));
  const startY = Math.min(height, Math.max(0, Math.floor(bbox.y)));
  const endX = Math.min(width, Math.max(startX, Math.ceil(bbox.x + bbox.w)));
  const endY = Math.min(height, Math.max(startY, Math.ceil(bbox.y + bbox.h)));

  return { startX, startY, endX, endY };
};

interface ColorEvidenceState {
  quantizedColors: Set<number>;
  colorSums: number[];
  colorSquareSums: number[][];
}

const createColorEvidenceState = (): ColorEvidenceState => ({
  quantizedColors: new Set<number>(),
  colorSums: [0, 0, 0],
  colorSquareSums: [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ],
});

const accumulateColorEvidence = (
  pixels: Uint8ClampedArray,
  index: number,
  state: ColorEvidenceState,
): void => {
  // 8 段階へ量子化するのは、JPEG/リサンプルの ±1-2ch の揺らぎを
  // 色数として水増ししないため。写真の色域はこの粒度でも面として広がる。
  state.quantizedColors.add(
    (pixels[index] >> 3) * 1024 + (pixels[index + 1] >> 3) * 32 + (pixels[index + 2] >> 3),
  );
  for (let row = 0; row < 3; row += 1) {
    const rowValue = pixels[index + row];
    state.colorSums[row] += rowValue;
    for (let column = 0; column < 3; column += 1) {
      state.colorSquareSums[row][column] += rowValue * pixels[index + column];
    }
  }
};

const measureColorEvidence = (
  state: ColorEvidenceState,
  colorSampleCount: number,
): { colorDiversity: number; colorVolumeEvidence: number } => {
  const covariance = state.colorSquareSums.map((row, rowIndex) =>
    row.map(
      (value, columnIndex) =>
        value / colorSampleCount -
        (state.colorSums[rowIndex] / colorSampleCount) *
          (state.colorSums[columnIndex] / colorSampleCount),
    ),
  );
  const totalColorVariance = covariance[0][0] + covariance[1][1] + covariance[2][2];
  const perpendicularColorRatio =
    totalColorVariance <= 1e-9
      ? 0
      : clamp01(
          (totalColorVariance - dominantCovarianceEigenvalue(covariance)) / totalColorVariance,
        );
  return {
    colorDiversity: clamp01(state.quantizedColors.size / 24),
    colorVolumeEvidence: clamp01(perpendicularColorRatio / 0.02),
  };
};

const measureHighTextureRegion = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  includePhotoEvidence: boolean,
): { textureScore: number; photoScore: number; isPhotoLike: boolean } => {
  if (pixels.length !== width * height * 4) {
    throw new Error("Image data length must equal width * height * 4");
  }

  const { startX, startY, endX, endY } = clampBbox(width, height, bbox);
  if (endX - startX < 3 || endY - startY < 3) {
    return { textureScore: 0, photoScore: 0, isPhotoLike: false };
  }

  let gradientSum = 0;
  let gradientSquaredSum = 0;
  let sumAbsGx = 0;
  let sumAbsGy = 0;
  let continuousGradientCount = 0;
  let strongGradientCount = 0;
  let sampleCount = 0;
  const colorEvidence = createColorEvidenceState();
  const colorSampleCount = (endX - startX) * (endY - startY);
  const luminanceWidth = endX - startX;
  const luminances = new Float64Array(luminanceWidth * (endY - startY));

  for (let y = startY; y < endY; y++) {
    for (let x = startX; x < endX; x++) {
      const index = (y * width + x) * 4;
      // Sobel は近傍 8 画素を参照するため、画素ごとに luminance を計算すると
      // 同じ画素を最大 9 回変換する。色統計の走査へ載せて一度だけ変換する。
      luminances[(y - startY) * luminanceWidth + (x - startX)] = toLuminance(
        pixels[index],
        pixels[index + 1],
        pixels[index + 2],
      );
      if (includePhotoEvidence) {
        accumulateColorEvidence(pixels, index, colorEvidence);
      }
    }
  }

  for (let y = startY + 1; y < endY - 1; y++) {
    for (let x = startX + 1; x < endX - 1; x++) {
      const center = (y - startY) * luminanceWidth + (x - startX);
      const topLeft = luminances[center - luminanceWidth - 1];
      const top = luminances[center - luminanceWidth];
      const topRight = luminances[center - luminanceWidth + 1];
      const left = luminances[center - 1];
      const right = luminances[center + 1];
      const bottomLeft = luminances[center + luminanceWidth - 1];
      const bottom = luminances[center + luminanceWidth];
      const bottomRight = luminances[center + luminanceWidth + 1];

      const gx = -topLeft + topRight + -2 * left + 2 * right + -bottomLeft + bottomRight;
      const gy = topLeft + 2 * top + topRight + -bottomLeft + -2 * bottom + -bottomRight;

      const magnitude = Math.sqrt(gx * gx + gy * gy) / SOBEL_MAX_MAGNITUDE;
      if (magnitude >= 0.02 && magnitude < 0.2) continuousGradientCount += 1;
      if (magnitude >= 0.2) strongGradientCount += 1;
      gradientSum += magnitude;
      gradientSquaredSum += magnitude * magnitude;
      sumAbsGx += Math.abs(gx);
      sumAbsGy += Math.abs(gy);
      sampleCount += 1;
    }
  }

  if (sampleCount === 0) {
    return { textureScore: 0, photoScore: 0, isPhotoLike: false };
  }

  const meanMagnitude = gradientSum / sampleCount;
  const varianceMagnitude = Math.max(0, gradientSquaredSum / sampleCount - meanMagnitude ** 2);
  const normalizedMean = clamp01(meanMagnitude / TEXTURE_MEAN_SCALE);
  const normalizedVariance = clamp01(varianceMagnitude / TEXTURE_VARIANCE_SCALE);
  const directionalDenominator = sumAbsGx + sumAbsGy;
  const directionalBalance =
    directionalDenominator === 0 ? 0 : 1 - Math.abs(sumAbsGx - sumAbsGy) / directionalDenominator;

  const baseTexture = clamp01(normalizedMean * 0.55 + normalizedVariance * 0.45);
  // 写真は強い輪郭線の間にも中程度の勾配が面として残る。線画や文字は
  // 勾配が縁へ集中し、平坦部はほぼ 0・縁だけ 0.2 超へ分かれる。方向偏りは
  // 強い水平縁を含む実写真まで線画扱いするため、連続階調の占有率を別の
  // 証拠として使う。
  const continuousTexture = clamp01(continuousGradientCount / sampleCount / 0.3);
  // AA 付き線画でも縁の両側に中程度勾配が並ぶ。写真との違いは、勾配質量が
  // 強い明暗縁へ集中し、写真の面内では中程度勾配が強縁より広く残る点にある。
  // 勾配の半分近くが強縁へ集中する窓は線画優位とみて勾配証拠を殺す。写真は
  // 色数の多さが別証拠として残り、ノイズ状の高周波だけを色数で通さない。
  const strongEdgeRatio =
    strongGradientCount / Math.max(1, strongGradientCount + continuousGradientCount);
  const continuousSurfaceEvidence = 1 - clamp01((strongEdgeRatio - 0.3) / 0.2);
  // ぼけた写真では勾配が弱く占有率が出ない。それでも画素色は少数の
  // トークンへ量子化できず、AA 付き線画 (背景・芯・縁の数色) とは色数で
  // 分かれる。24 色ビンは 100-1000 画素の証明窓で写真だけが届く下限。
  // ただし色数だけでは、細線の AA が作る多数の中間色を写真と誤認する。
  // 線画の色は bg→fg の一次元軸に乗るので、主成分から外れた色域の広がりを
  // 色数証拠の前提にする。実写真は素材色・陰影で垂直方向へも分散が残る。
  let colorVolumeEvidence = 0;
  let colorDiversity = 0;
  if (includePhotoEvidence) {
    const measuredColorEvidence = measureColorEvidence(colorEvidence, colorSampleCount);
    colorVolumeEvidence = measuredColorEvidence.colorVolumeEvidence;
    colorDiversity = measuredColorEvidence.colorDiversity;
  }
  const photoColorDiversity = colorDiversity * colorVolumeEvidence;
  const legacyTextureScore = clamp01(baseTexture * (0.2 + 0.8 * directionalBalance));
  const gradientTexture = Math.max(
    legacyTextureScore * continuousSurfaceEvidence,
    continuousTexture * continuousSurfaceEvidence,
  );
  const textureScore = legacyTextureScore;
  const photoScore = Math.max(gradientTexture, photoColorDiversity);

  return {
    textureScore,
    photoScore,
    isPhotoLike: photoScore > 0.6,
  };
};

export function detectHighTextureRegion(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
): { textureScore: number; photoScore: number; isPhotoLike: boolean } {
  return measureHighTextureRegion(pixels, width, height, bbox, true);
}

export const measureTextureGradientScore = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
): number => measureHighTextureRegion(pixels, width, height, bbox, false).textureScore;
