import type { DiffBoundingBox } from "../type.js";

interface Point {
  x: number;
  y: number;
}

const SOBEL_GX = [-1, 0, 1, -2, 0, 2, -1, 0, 1];
const SOBEL_GY = [-1, -2, -1, 0, 0, 0, 1, 2, 1];
const EDGE_THRESHOLD = 96;
const MAX_HAUSDORFF_EDGE_POINTS = 1024;

function clampRegion(region: DiffBoundingBox, width: number, height: number): DiffBoundingBox {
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
}

// 同じ画像を領域ごとに何度も渡される。9分割なら同じ変換を9回やることになり、
// 実寸の画面では数千万画素の変換が丸ごと繰り返される。中身が変わらない限り
// 使い回す。参照が消えたら一緒に消えるので、持ち続けにはならない。
const luminanceCache = new WeakMap<Uint8ClampedArray, Float64Array>();

function toLuminance(pixels: Uint8ClampedArray): Float64Array {
  const cached = luminanceCache.get(pixels);
  if (cached?.length === pixels.length / 4) {
    return cached;
  }

  const luminance = new Float64Array(pixels.length / 4);

  for (let pixelIndex = 0; pixelIndex < luminance.length; pixelIndex++) {
    const rgbaIndex = pixelIndex * 4;
    const r = pixels[rgbaIndex];
    const g = pixels[rgbaIndex + 1];
    const b = pixels[rgbaIndex + 2];
    luminance[pixelIndex] = 0.299 * r + 0.587 * g + 0.114 * b;
  }

  luminanceCache.set(pixels, luminance);
  return luminance;
}

function kernelTouchesIgnoreMask(
  ignoreMask: Uint8Array | undefined,
  width: number,
  x: number,
  y: number,
): boolean {
  if (!ignoreMask) return false;
  for (let offsetY = -1; offsetY <= 1; offsetY++) {
    for (let offsetX = -1; offsetX <= 1; offsetX++) {
      if (ignoreMask[(y + offsetY) * width + x + offsetX] === 1) return true;
    }
  }
  return false;
}

function detectEdges(
  luminance: Float64Array,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  ignoreMask?: Uint8Array,
): Point[] {
  const region = clampRegion(bbox, width, height);
  if (region.w < 3 || region.h < 3) {
    return [];
  }

  const points: Point[] = [];
  const startX = Math.max(region.x + 1, 1);
  const startY = Math.max(region.y + 1, 1);
  const endX = Math.min(region.x + region.w - 1, width - 1);
  const endY = Math.min(region.y + region.h - 1, height - 1);

  for (let y = startY; y < endY; y++) {
    for (let x = startX; x < endX; x++) {
      // Sobel の 3x3 窓に除外画素が一つでもあれば、その中心点も評価しない。
      // 値を黒へ置換するとマスク境界そのものが偽の輪郭になるため。
      if (kernelTouchesIgnoreMask(ignoreMask, width, x, y)) continue;

      let gx = 0;
      let gy = 0;
      let kernelIndex = 0;

      for (let offsetY = -1; offsetY <= 1; offsetY++) {
        for (let offsetX = -1; offsetX <= 1; offsetX++) {
          const index = (y + offsetY) * width + x + offsetX;
          const value = luminance[index];
          gx += value * SOBEL_GX[kernelIndex];
          gy += value * SOBEL_GY[kernelIndex];
          kernelIndex += 1;
        }
      }

      const magnitude = Math.hypot(gx, gy);
      if (magnitude >= EDGE_THRESHOLD) {
        points.push({ x, y });
      }
    }
  }

  return points;
}

interface EdgeCoordinates {
  xs: Float64Array;
  ys: Float64Array;
}

const edgeCoordinates = (points: Point[]): EdgeCoordinates => {
  const xs = new Float64Array(points.length);
  const ys = new Float64Array(points.length);
  for (let index = 0; index < points.length; index += 1) {
    xs[index] = points[index]?.x ?? 0;
    ys[index] = points[index]?.y ?? 0;
  }
  return { xs, ys };
};

// shift は target 側へ掛ける平行移動。最近傍の比較は二乗距離で行い、
// 戻り値にする最大値だけを最後に平方根へ戻す。点が整数座標なので比較順序は
// 厳密なユークリッド距離と同じで、従来の逐点 hypot と object 生成が要らない。
function directedHausdorffShifted(
  source: EdgeCoordinates,
  target: EdgeCoordinates,
  shiftX: number,
  shiftY: number,
): number {
  let maxDistanceSquared = 0;

  for (let sourceIndex = 0; sourceIndex < source.xs.length; sourceIndex += 1) {
    const sourceX = source.xs[sourceIndex] ?? 0;
    const sourceY = source.ys[sourceIndex] ?? 0;
    let minDistanceSquared = Number.POSITIVE_INFINITY;

    for (let targetIndex = 0; targetIndex < target.xs.length; targetIndex += 1) {
      const distanceX = sourceX - ((target.xs[targetIndex] ?? 0) + shiftX);
      const distanceY = sourceY - ((target.ys[targetIndex] ?? 0) + shiftY);
      const distanceSquared = distanceX ** 2 + distanceY ** 2;
      if (distanceSquared < minDistanceSquared) {
        minDistanceSquared = distanceSquared;
      }
      if (minDistanceSquared === 0) {
        break;
      }
    }

    if (minDistanceSquared > maxDistanceSquared) {
      maxDistanceSquared = minDistanceSquared;
    }
  }

  return Math.sqrt(maxDistanceSquared);
}

function directedHausdorff(source: Point[], target: Point[]): number {
  return directedHausdorffShifted(edgeCoordinates(source), edgeCoordinates(target), 0, 0);
}

function sampleEdgePoints(points: Point[], cap: number = MAX_HAUSDORFF_EDGE_POINTS): Point[] {
  if (points.length <= cap) {
    return points;
  }

  const sampled: Point[] = [];
  const lastIndex = points.length - 1;
  for (let index = 0; index < cap; index += 1) {
    sampled.push(points[Math.round((index * lastIndex) / (cap - 1))]);
  }

  return sampled;
}

export const computeHausdorff = (
  imgA: Uint8ClampedArray,
  imgB: Uint8ClampedArray,
  width: number,
  height: number,
  bbox?: DiffBoundingBox,
  ignoreMask?: Uint8Array,
): number => {
  if (imgA.length !== width * height * 4 || imgB.length !== width * height * 4) {
    throw new Error("Image data length must equal width * height * 4");
  }
  if (ignoreMask !== undefined && ignoreMask.length !== width * height) {
    throw new Error("ignoreMask length must equal width * height");
  }

  const region = bbox ? clampRegion(bbox, width, height) : { x: 0, y: 0, w: width, h: height };
  if (region.w === 0 || region.h === 0) {
    return 0;
  }

  const luminanceA = toLuminance(imgA);
  const luminanceB = toLuminance(imgB);
  const edgesA = detectEdges(luminanceA, width, height, region, ignoreMask);
  const edgesB = detectEdges(luminanceB, width, height, region, ignoreMask);

  if (edgesA.length === 0 && edgesB.length === 0) {
    return 0;
  }

  if (edgesA.length === 0 || edgesB.length === 0) {
    return 1;
  }

  // LP 全画面では edge 点が数万点になり、厳密 Hausdorff の O(n*m) が
  // compare 全体を timeout させる。pixelmatch / gridSummary の精密な差分は
  // 維持し、shape 補助指標だけ決定的サンプリングで上限を持たせる。
  const sampledEdgesA = sampleEdgePoints(edgesA);
  const sampledEdgesB = sampleEdgePoints(edgesB);
  const distance = Math.max(
    directedHausdorff(sampledEdgesA, sampledEdgesB),
    directedHausdorff(sampledEdgesB, sampledEdgesA),
  );
  const diagonal = Math.hypot(region.w, region.h);

  if (diagonal === 0) {
    return 0;
  }

  return Math.min(1, Math.max(0, distance / diagonal));
};

// 平行移動を除いた形状差。
//
// 同じ要素がラスタライザ差や座標丸めで ±数px ずれると、生の Hausdorff は
// 移動量ぶん悪化して「同じ形状」を弾いてしまう。一方ずつ ±maxShiftPx の
// 全オフセットを試し、最小の対称 Hausdorff を返すことで、移動量を除いた
// 形状差だけを残す。欠落・別形状の要素はどのオフセットでも一致しないので
// 救済しない。
// 距離計算は O(offsets × edges²) になるため、ここだけは sample 上限を
// 絞る。サンプルが粗くなる分の誤差は ±1-2 画素程度で、形状の有無判定には
// 十分な解像度を保つ。
const TOLERANT_HAUSDORFF_EDGE_POINTS = 128;

export const computeShiftTolerantHausdorff = (
  imgA: Uint8ClampedArray,
  imgB: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  ignoreMask?: Uint8Array,
  maxShiftPx = 3,
): number => {
  if (imgA.length !== width * height * 4 || imgB.length !== width * height * 4) {
    throw new Error("Image data length must equal width * height * 4");
  }
  if (ignoreMask !== undefined && ignoreMask.length !== width * height) {
    throw new Error("ignoreMask length must equal width * height");
  }

  const region = clampRegion(bbox, width, height);
  if (region.w === 0 || region.h === 0) {
    return 0;
  }

  const luminanceA = toLuminance(imgA);
  const luminanceB = toLuminance(imgB);
  const edgesA = sampleEdgePoints(
    detectEdges(luminanceA, width, height, region, ignoreMask),
    TOLERANT_HAUSDORFF_EDGE_POINTS,
  );
  const edgesB = sampleEdgePoints(
    detectEdges(luminanceB, width, height, region, ignoreMask),
    TOLERANT_HAUSDORFF_EDGE_POINTS,
  );

  if (edgesA.length === 0 && edgesB.length === 0) {
    return 0;
  }
  if (edgesA.length === 0 || edgesB.length === 0) {
    return 1;
  }

  const coordinatesA = edgeCoordinates(edgesA);
  const coordinatesB = edgeCoordinates(edgesB);
  let best = Number.POSITIVE_INFINITY;
  for (let dy = -maxShiftPx; dy <= maxShiftPx; dy++) {
    for (let dx = -maxShiftPx; dx <= maxShiftPx; dx++) {
      const distance = Math.max(
        directedHausdorffShifted(coordinatesA, coordinatesB, dx, dy),
        directedHausdorffShifted(coordinatesB, coordinatesA, -dx, -dy),
      );
      if (distance < best) {
        best = distance;
      }
      // 原点ずれ0の完全一致は下限。これ以上探索しても小さくならない。
      if (best === 0) {
        break;
      }
    }
    if (best === 0) {
      break;
    }
  }

  const diagonal = Math.hypot(region.w, region.h);
  if (diagonal === 0) {
    return 0;
  }

  return Math.min(1, Math.max(0, best / diagonal));
};
