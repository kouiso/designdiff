// モバイルキャプチャでは scrollable 領域だけが上へ数十pxずれ、固定フッタ側は
// ずれない断面付きの写り方をすることがある。全体平行移動として検出すると
// 固定要素が邪魔して採用されず、かといって各クラスタが自由に大移動を選べると
// 本物の配置差まで消える。帯ごとのrow profileが同じ大きな負方向ずれを示し、
// 下側の帯が 0 に戻るときだけ、撮影由来の区間ずれとして分類器へ渡す。
export interface CaptureShiftEvidence {
  dy: number;
  startY: number;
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

interface RowTransitionCosts {
  shiftedCost: Float64Array;
  unshiftedCost: Float64Array;
  shiftedValid: Uint8Array;
}

const buildRowTransitionCosts = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  dy: number,
): RowTransitionCosts => {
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
  return { shiftedCost, unshiftedCost, shiftedValid };
};

// kind=end は「boundary より上がずれ、下が固定」、kind=start は
// 「boundary より上が固定、下がずれ」の費用を測る。反対側の断面は
// 候補に共通の定数として効くため、片側ずつ独立に最小点を取れる。
const estimateTransitionY = (
  costs: RowTransitionCosts,
  height: number,
  dy: number,
  coarseY: number,
  searchStart: number,
  searchEnd: number,
  kind: "start" | "end",
): number => {
  const shift = -dy;
  if (!Number.isInteger(shift) || shift <= 0 || shift >= height) return coarseY;
  const start = Math.max(0, Math.min(height - 1, Math.round(searchStart)));
  const end = Math.max(0, Math.min(height - 1, Math.round(searchEnd)));
  if (end <= start) return coarseY;
  let bestCost = Number.POSITIVE_INFINITY;
  const boundaryCosts = new Map<number, number>();
  for (let boundary = start; boundary <= end; boundary += 1) {
    let cost = 0;
    let evaluated = 0;
    for (let y = 0; y < height; y += 1) {
      const useShifted = kind === "end" ? y < boundary : y >= boundary;
      if (useShifted) {
        // 始点推定では boundary 直後の shift 行が真空帯になり、逆方向へ
        // 辿れる画素が無い。誤って固定ヘッダ側と突き合わせると、始点を
        // shift ぶんだけ下へ引き寄せるため、費用の母数から外す。
        if (kind === "start" && y < boundary + shift) continue;
        if (costs.shiftedValid[y] !== 1) continue;
        cost += costs.shiftedCost[y];
      } else {
        cost += costs.unshiftedCost[y];
      }
      evaluated += 1;
    }
    if (evaluated === 0) continue;
    const normalized = cost / evaluated;
    boundaryCosts.set(boundary, normalized);
    if (normalized < bestCost) bestCost = normalized;
  }
  if (!Number.isFinite(bestCost)) return coarseY;
  // 空白行では平坦な費用差が出るが、固定要素の直前で止まる最小点だけは
  // 明確に悪化する。同点扱いで下端へ寄せると固定要素自体をずらすため、
  // ここでは厳密な最小点を使う。
  for (let boundary = start; boundary <= end; boundary += 1) {
    if (boundaryCosts.get(boundary) === bestCost) return boundary;
  }
  return coarseY;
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
      let evaluated = 0;
      for (let y = start; y < end; y += 1) {
        const sourceY = y + shift;
        if (sourceY < 0 || sourceY >= height) continue;
        sum += Math.abs(design[y] - screenshot[sourceY]);
        evaluated += 1;
      }
      if (evaluated === 0) continue;
      candidates.push({ shift, error: sum / evaluated });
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

// 上部の system UI だけが取り込み条件でずれる写りは、128px 帯の大半が
// 正しく並ぶと粗い帯検出へ埋もれる。帯検出が立たない時だけ、先頭から
// 224px までの区間ずれモデルを直接採点する。真空になる先頭行は費用の
// 母数に入れない (correctCaptureShiftPixels で mask される画素)。
const TOP_SECTION_MAX_END = 224;
const TOP_SECTION_EVALUATE_ROWS = 400;
// 小さい安全領域差でもヘッダだけがずれる。下の本文が固定に残る断面モデルで
// 直接採点するため、全体平行移動と混ぜる必要はない。
const MIN_TOP_SECTION_SHIFT = MIN_CAPTURE_SHIFT;
const MIN_TOP_SECTION_IMPROVEMENT = 0.05;
const MIN_TOP_SECTION_TOP_IMPROVEMENT = 0.1;
// 断面より下は固定帯なので、逆にずらすと悪化するはず。一様な平行移動では
// 下側もずらした方が合うため、この符号で実配置差と分ける。
const MIN_TOP_SECTION_BOTTOM_MISMATCH = 0.02;

const detectTopCaptureShift = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
): CaptureShiftEvidence | undefined => {
  const designInk = rowInkProfile(designPixels, width, height);
  const screenshotInk = rowInkProfile(screenshotPixels, width, height);
  const designLuminance = rowMeanLuminanceProfile(designPixels, width, height);
  const screenshotLuminance = rowMeanLuminanceProfile(screenshotPixels, width, height);
  const evaluateEnd = Math.min(height, TOP_SECTION_EVALUATE_ROWS);
  let best:
    | {
        dy: number;
        endY: number;
        meanCost: number;
        baselineCost: number;
        topGain: number;
        bottomMismatch: number;
      }
    | undefined;
  for (let dy = -SEARCH_SHIFT; dy <= -MIN_TOP_SECTION_SHIFT; dy += 1) {
    for (let endY = 32; endY <= Math.min(TOP_SECTION_MAX_END, evaluateEnd - 16); endY += 1) {
      let shiftedModelCost = 0;
      let baselineCost = 0;
      let topShiftedCost = 0;
      let topBaselineCost = 0;
      let topEvaluated = 0;
      let bottomUnshiftedCost = 0;
      let bottomShiftedCost = 0;
      let bottomEvaluated = 0;
      for (let y = 0; y < evaluateEnd; y += 1) {
        const unshifted = rowProfileCost(
          designInk[y],
          screenshotInk[y],
          designLuminance[y],
          screenshotLuminance[y],
        );
        baselineCost += unshifted;
        const sourceY = y + dy;
        if (y < endY) {
          if (sourceY >= 0 && sourceY < height) {
            const shifted = rowProfileCost(
              designInk[y],
              screenshotInk[sourceY],
              designLuminance[y],
              screenshotLuminance[sourceY],
            );
            shiftedModelCost += shifted;
            topShiftedCost += shifted;
            topBaselineCost += unshifted;
            topEvaluated += 1;
          }
        } else {
          shiftedModelCost += unshifted;
          if (sourceY >= 0 && sourceY < height) {
            bottomUnshiftedCost += unshifted;
            bottomShiftedCost += rowProfileCost(
              designInk[y],
              screenshotInk[sourceY],
              designLuminance[y],
              screenshotLuminance[sourceY],
            );
            bottomEvaluated += 1;
          }
        }
      }
      if (topEvaluated < 16) continue;
      const meanCost = shiftedModelCost / evaluateEnd;
      const meanBaselineCost = baselineCost / evaluateEnd;
      const topGain = (topBaselineCost - topShiftedCost) / topEvaluated;
      if (
        best === undefined ||
        meanCost < best.meanCost ||
        (meanCost === best.meanCost && Math.abs(dy) < Math.abs(best.dy))
      ) {
        best = {
          dy,
          endY,
          meanCost,
          baselineCost: meanBaselineCost,
          topGain,
          bottomMismatch:
            bottomEvaluated === 0 ? 0 : (bottomShiftedCost - bottomUnshiftedCost) / bottomEvaluated,
        };
      }
    }
  }
  if (!best) return undefined;
  if (best.baselineCost - best.meanCost < MIN_TOP_SECTION_IMPROVEMENT) return undefined;
  if (best.topGain < MIN_TOP_SECTION_TOP_IMPROVEMENT) return undefined;
  if (best.bottomMismatch < MIN_TOP_SECTION_BOTTOM_MISMATCH) return undefined;
  return {
    dy: best.dy,
    startY: 0,
    endY: best.endY,
    // 帯検出を通っていないので支持帯数は推定モデルの直接証拠として 0 にする。
    supportBandCount: 0,
  };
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
    // 可能性がある。固定フッタ/ナビが残る形だけを許す。ただし固定キーボードの
    // ように行が周期化していると、固定帯でも row profile は隣のキー行へ寄る。
    // 3帯以上が同じ大移動を支持し、断面推定がその先を返す場合は、周期エイリアスを
    // 固定帯不在と誤認しない。
    const returnsToSmall = bands
      .slice(index + support.length)
      .some((candidate) => Math.abs(candidate.shift) <= SMALL_STABLE_SHIFT);
    if (!returnsToSmall && support.length < 3) continue;
    const coarseStartY = band.start;
    const coarseEndY = support[support.length - 1].end;
    const costs = buildRowTransitionCosts(
      designPixels,
      screenshotPixels,
      width,
      height,
      band.shift,
    );
    // 帯検出の下端は最終支持帯の下端で粗く、実断面は最初の非支持帯の
    // 途中にも入る。逆に下端まで狭めると、その帯の中にある固定要素の
    // 直前を選べない。非支持帯も1帯ぶん探索へ含める。
    const endSearchEnd = after?.end ?? coarseEndY;
    const endY = estimateTransitionY(
      costs,
      height,
      band.shift,
      coarseEndY,
      coarseEndY - BAND_STEP,
      endSearchEnd,
      "end",
    );
    // 周期エイリアス例外でも、断面が画像下端の検査外へ出るなら固定帯は
    // 確認できていない。これは一様な平行移動と区別できないので撮影断面にしない。
    if (!returnsToSmall && endY >= height - FRAME_MARGIN) continue;
    // 支持帯の開始も粗い。固定ヘッダの途中でずれ始めた場合は前の帯へ、
    // 支持帯内で始まった場合は次の帯までを見て、補正が固定ヘッダを
    // ずらさないように始点も保持する。
    const estimatedStartY = estimateTransitionY(
      costs,
      height,
      band.shift,
      coarseStartY,
      coarseStartY - BAND_STEP,
      Math.min(coarseStartY + BAND_STEP, endY),
      "start",
    );
    // 数行の誤差で先頭を固定扱いすると、真空帯の外に残った数行が致命的な
    // 色差として戻る。固定ヘッダとして意味を持つ高さに届かない始点は、
    // 先頭からのずれとして丸める。
    const startY = estimatedStartY <= SMALL_STABLE_SHIFT ? 0 : estimatedStartY;
    return {
      dy: band.shift,
      startY,
      endY,
      supportBandCount: support.length,
    };
  }
  return detectTopCaptureShift(designPixels, screenshotPixels, width, height);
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
  const startY = Math.max(0, Math.min(height, Math.round(captureShift.startY)));
  const endY = Math.max(startY, Math.min(height, Math.round(captureShift.endY)));
  if (!Number.isInteger(shift) || shift <= 0 || shift >= height) return undefined;
  if (screenshotPixels.length !== width * height * 4) return undefined;
  const corrected = new Uint8ClampedArray(screenshotPixels.length);
  const vacuumMask = new Uint8Array(width * height);
  let vacuumPixelCount = 0;
  for (let y = 0; y < height; y += 1) {
    const sourceY = y < startY || y >= endY ? y : y - shift < startY ? -1 : y - shift;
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
