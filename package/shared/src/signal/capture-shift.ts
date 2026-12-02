// モバイルキャプチャでは scrollable 領域だけが上へ数十pxずれ、固定フッタ側は
// ずれない断面付きの写り方をすることがある。全体平行移動として検出すると
// 固定要素が邪魔して採用されず、かといって各クラスタが自由に大移動を選べると
// 本物の配置差まで消える。帯ごとのrow profileが同じ大きな負方向ずれを示し、
// 下側の帯が 0 に戻るときだけ、撮影由来の区間ずれとして分類器へ渡す。
export interface CaptureShiftEvidence {
  dy: number;
  endY: number;
  supportBandCount: number;
}

const BAND_START = 80;
const BAND_STEP = 128;
const FRAME_MARGIN = 80;
const SEARCH_SHIFT = 80;
const MIN_CAPTURE_SHIFT = 8;
const SMALL_STABLE_SHIFT = 4;
const MIN_PROFILE_IMPROVEMENT = 0.01;

interface BandShift {
  start: number;
  end: number;
  shift: number;
  error: number;
  zeroError: number;
  tiedBestCount: number;
}

const rowInkProfile = (pixels: Uint8ClampedArray, width: number, height: number): Float64Array => {
  const rows = new Float64Array(height);
  for (let y = 0; y < height; y += 1) {
    let ink = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      if (pixels[offset] + pixels[offset + 1] + pixels[offset + 2] < 600) ink += 1;
    }
    rows[y] = ink / width;
  }
  return rows;
};

const rowMeanLuminanceProfile = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): Float64Array => {
  const rows = new Float64Array(height);
  for (let y = 0; y < height; y += 1) {
    let sum = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      sum += (pixels[offset] + pixels[offset + 1] + pixels[offset + 2]) / 3;
    }
    rows[y] = sum / width;
  }
  return rows;
};

const rowProfileCost = (
  designInk: number,
  screenshotInk: number,
  designLuminance: number,
  screenshotLuminance: number,
): number =>
  Math.abs(designInk - screenshotInk) * 8 + Math.abs(designLuminance - screenshotLuminance) / 255;

const estimateTransitionY = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  dy: number,
  coarseEndY: number,
): number => {
  const shift = -dy;
  if (!Number.isInteger(shift) || shift <= 0 || shift >= height) return coarseEndY;
  const designInk = rowInkProfile(designPixels, width, height);
  const screenshotInk = rowInkProfile(screenshotPixels, width, height);
  const designLuminance = rowMeanLuminanceProfile(designPixels, width, height);
  const screenshotLuminance = rowMeanLuminanceProfile(screenshotPixels, width, height);
  const shiftedCost = new Float64Array(height);
  const unshiftedCost = new Float64Array(height);
  const shiftedValid = new Uint8Array(height);
  for (let y = 0; y < height; y += 1) {
    const shiftedSourceY = y + dy;
    if (shiftedSourceY >= 0 && shiftedSourceY < height) {
      shiftedCost[y] = rowProfileCost(
        designInk[y],
        screenshotInk[shiftedSourceY],
        designLuminance[y],
        screenshotLuminance[shiftedSourceY],
      );
      shiftedValid[y] = 1;
    }
    unshiftedCost[y] = rowProfileCost(
      designInk[y],
      screenshotInk[y],
      designLuminance[y],
      screenshotLuminance[y],
    );
  }

  // 帯検出の endY は最終帯の下端で粗い。断面はその帯の途中にもありうるため、
  // 直前の1帯から粗い下端までだけを探索する。空白行が多い画面では費用差が
  // 小さく、断面の候補が平坦に並ぶ。
  const searchStart = Math.max(shift + 1, coarseEndY - BAND_STEP);
  const searchEnd = Math.min(height - 1, coarseEndY);
  if (searchEnd <= searchStart) return coarseEndY;
  let bestCost = Number.POSITIVE_INFINITY;
  const costs = new Map<number, number>();
  for (let boundary = searchStart; boundary <= searchEnd; boundary += 1) {
    let cost = 0;
    let evaluated = 0;
    for (let y = shift; y < height; y += 1) {
      if (y < boundary) {
        if (shiftedValid[y] !== 1) continue;
        cost += shiftedCost[y];
      } else {
        cost += unshiftedCost[y];
      }
      evaluated += 1;
    }
    if (evaluated === 0) continue;
    const normalized = cost / evaluated;
    costs.set(boundary, normalized);
    if (normalized < bestCost) bestCost = normalized;
  }
  if (!Number.isFinite(bestCost)) return coarseEndY;
  // 空白行では平坦な費用差が出るが、固定要素の直前で止まる最小点だけは
  // 明確に悪化する。同点扱いで下端へ寄せると固定要素自体をずらすため、
  // ここでは厳密な最小点を使う。
  let selected = searchStart;
  for (let boundary = searchStart; boundary <= searchEnd; boundary += 1) {
    if (costs.get(boundary) === bestCost) {
      selected = boundary;
      break;
    }
  }
  return selected;
};

const measureBandShifts = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
): BandShift[] => {
  const design = rowInkProfile(designPixels, width, height);
  const screenshot = rowInkProfile(screenshotPixels, width, height);
  const bands: BandShift[] = [];
  for (let start = BAND_START; start < height - FRAME_MARGIN; start += BAND_STEP) {
    const end = Math.min(start + BAND_STEP, height - FRAME_MARGIN);
    if (end - start < 16) continue;
    const candidates: { shift: number; error: number }[] = [];
    for (let shift = -SEARCH_SHIFT; shift <= SEARCH_SHIFT; shift += 1) {
      let sum = 0;
      for (let y = start; y < end; y += 1) {
        sum += Math.abs(design[y] - screenshot[y + shift]);
      }
      candidates.push({ shift, error: sum / (end - start) });
    }
    candidates.sort(
      (left, right) => left.error - right.error || Math.abs(left.shift) - Math.abs(right.shift),
    );
    const best = candidates[0];
    const zero = candidates.find((candidate) => candidate.shift === 0);
    if (!best || !zero) continue;
    bands.push({
      start,
      end,
      shift: best.shift,
      error: best.error,
      zeroError: zero.error,
      tiedBestCount: candidates.filter(
        (candidate) => Math.abs(candidate.error - best.error) < 1e-12,
      ).length,
    });
  }
  return bands;
};

export const detectCaptureShift = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
): CaptureShiftEvidence | undefined => {
  if (width <= 0 || height <= BAND_START + FRAME_MARGIN + 16) return undefined;
  if (designPixels.length < width * height * 4 || screenshotPixels.length < width * height * 4) {
    return undefined;
  }
  const bands = measureBandShifts(designPixels, screenshotPixels, width, height);
  for (const [index, band] of bands.entries()) {
    if (band.shift >= -MIN_CAPTURE_SHIFT || band.tiedBestCount !== 1) continue;
    if (band.zeroError - band.error < MIN_PROFILE_IMPROVEMENT) continue;
    const support: BandShift[] = [band];
    for (let next = index + 1; next < bands.length; next += 1) {
      const candidate = bands[next];
      if (Math.abs(candidate.shift - band.shift) <= 2 && candidate.shift <= -MIN_CAPTURE_SHIFT) {
        support.push(candidate);
        continue;
      }
      break;
    }
    const after = bands[index + support.length];
    // 1帯だけの検出は、次の帯も別の大きなずれなら scroll 内容差と区別できない。
    // 次が小さいずれへ戻る (固定要素・短いコンテンツ) ときだけ撮影断面とみなす。
    if (support.length === 1 && after && Math.abs(after.shift) > SMALL_STABLE_SHIFT) continue;
    // 下側のどこかが 0 付近へ戻らない一様な大移動は、撮影断面ではなく実配置差の
    // 可能性がある。固定フッタ/ナビが残る形だけを許す。
    const returnsToSmall = bands
      .slice(index + support.length)
      .some((candidate) => Math.abs(candidate.shift) <= SMALL_STABLE_SHIFT);
    if (!returnsToSmall) continue;
    const coarseEndY = support[support.length - 1].end;
    return {
      dy: band.shift,
      endY: estimateTransitionY(
        designPixels,
        screenshotPixels,
        width,
        height,
        band.shift,
        coarseEndY,
      ),
      supportBandCount: support.length,
    };
  }
  return undefined;
};

export interface CaptureShiftCorrection {
  pixels: Uint8ClampedArray<ArrayBuffer>;
  vacuumMask: Uint8Array;
  vacuumPixelCount: number;
}

export const correctCaptureShiftPixels = (
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  captureShift: CaptureShiftEvidence,
): CaptureShiftCorrection | undefined => {
  const shift = -captureShift.dy;
  const endY = Math.max(shift, Math.min(height, Math.round(captureShift.endY)));
  if (!Number.isInteger(shift) || shift <= 0 || shift >= height) return undefined;
  if (screenshotPixels.length !== width * height * 4) return undefined;
  const corrected = new Uint8ClampedArray(screenshotPixels.length);
  const vacuumMask = new Uint8Array(width * height);
  let vacuumPixelCount = 0;
  for (let y = 0; y < height; y += 1) {
    const sourceY = y < shift ? -1 : y < endY ? y - shift : y;
    for (let x = 0; x < width; x += 1) {
      const targetPixel = y * width + x;
      const targetOffset = targetPixel * 4;
      if (sourceY < 0) {
        vacuumMask[targetPixel] = 1;
        vacuumPixelCount += 1;
        continue;
      }
      const sourceOffset = (sourceY * width + x) * 4;
      corrected[targetOffset] = screenshotPixels[sourceOffset];
      corrected[targetOffset + 1] = screenshotPixels[sourceOffset + 1];
      corrected[targetOffset + 2] = screenshotPixels[sourceOffset + 2];
      corrected[targetOffset + 3] = screenshotPixels[sourceOffset + 3];
    }
  }
  return { pixels: corrected, vacuumMask, vacuumPixelCount };
};
