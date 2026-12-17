// テキストブロックの行折り返し差分の分類。
//
// WHY: 同一フォント・同一文字列・同じカラム幅でも、ラスタライザごとの
//      グリフ進行量の測定差 (Skia と Figma の描画器) で行の折り返し位置が
//      ずれる。グリフが次の行へ移ると「どの平行移動でも説明できない」差分に
//      なるため、同一トークン分類 (glyph-edge-raster のトポロジ拘束) でも
//      弾かれる。折り返し位置は描画器の測定実装依存で、アプリ側の実装誤り
//      ではない (designdiff#230)。
//      証明にはトポロジではなく、テキストブロック全体で保存される不変量を
//      使う: 同一 bg/fg トークン・総インク量・行バンド数・インク連結成分数
//      (グリフ片数)。文字列の置換は連結成分数とインク量で弾く。

import {
  type RasterWindow,
  colorAt,
  colorsShareRasterAxis,
  countChangedPixels,
  foregroundExtreme,
  inkCoverage,
  isOnAxisBlend,
  isOnAxisBlendWhenChanged,
  blendAlphaAndResidual,
  resolveMatchingBackground,
  toHex,
} from "./glyph-edge-raster.js";

import type { DiffBoundingBox } from "../type.js";

export interface TextReflowEvidence {
  classification: "text-block-reflow";
  changedPixelCount: number;
  backgroundHex: string;
  foregroundHex: string;
  inkCoverageDelta: number;
  designComponentCount: number;
  screenshotComponentCount: number;
  designLineCount: number;
  screenshotLineCount: number;
}

// 同じ文字列が別描画器で折り返されたとき、ブロック全体のインク量は
// per-glyph の被覆差が平均化されて小さく収まる。文字列置換・グリフ欠落は
// この範囲を越えるので 0.30 で切る (単独 cluster の 0.25 より広いのは、
// ブロック単位では窓境界に触れるグリフの出入りが残るため)。
const MAX_REFLOW_INK_DELTA = 0.3;
// 同じ文字列ならインクの連結成分 (ひとまとまりの墨の塊 = グリフ片) の数は
// 一致する。トラッキング差で隣接グリフが繋がったり離れたりする程度の揺れを
// 許容して 0.15 で切る。別の文字列は成分数がずれるので弾ける。
const MAX_COMPONENT_DELTA = 0.15;
// 行バンド判定で「墨がある行」とみなす、ブレンド alpha のしきい値。
const LINE_INK_ALPHA = 0.35;
// 行バンドとして数える最小の高さ。ベタ面の端が滲んだ 1-2px の帯は行と数えない。
const MIN_LINE_BAND_HEIGHT = 5;
// 証明窓は差分 cluster の外接矩形から広げる。差分が行内の一部のグリフ
// だけを含むと、窓の辺がインクで埋まって共通背景を推定できない。一方で
// 広げすぎると隣の要素 (色付きボタン等) が窓に入り、軸外画素として弾か
// れる。小さい順に試して最初に証明が取れた窓を採用する。32px は、進行量差で
// 行頭が数文字動いた断片が cluster 単位に残った時だけ届く最後の窓とする。
const REFLOW_WINDOW_PADDINGS = [2, 8, 16, 32] as const;
// 進行量差では差分片が文字列全体よりずっと狭い。縦まで同じだけ広げると
// 入力枠やボタンを拾って前景軸を壊すので、行の高さへ留めて横だけ広げる。
const HORIZONTAL_ADVANCE_WINDOW_PADDINGS = [
  { horizontal: 24, vertical: 2 },
  { horizontal: 32, vertical: 2 },
  { horizontal: 40, vertical: 2 },
  { horizontal: 48, vertical: 2 },
  { horizontal: 24, vertical: 4 },
  { horizontal: 32, vertical: 4 },
  { horizontal: 40, vertical: 4 },
  { horizontal: 48, vertical: 4 },
] as const;
// 連結成分として数える最小ブロック数。半分の解像度に縮小したマスク上の
// 1ブロックは元の 2x2 画素に相当するので、3ブロックは実質 ~12px の墨。
const MIN_COMPONENT_PIXELS = 3;
// 2x2 へ縮小すると 1 画素の墨がブロック全体へ膨らみ、隣接グリフ同士が
// 実際より強く繋がって成分数を潰す。描画器差を見る物差しなので、成分数は
// 元解像度の強インクで数える。
const COMPONENT_DOWNSCALE = 1;

interface LineBand {
  top: number;
  bottom: number;
}

// 行ごとのインク量ヒストグラムから、墨を含む連続行バンドを切り出す。
const lineBands = (
  pixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  background: readonly number[],
  foreground: readonly number[],
  ignoreMask?: Uint8Array,
): LineBand[] => {
  const bands: LineBand[] = [];
  let open = -1;
  for (let y = window.top; y < window.bottom; y++) {
    let rowInk = 0;
    for (let x = window.left; x < window.right; x++) {
      const index = y * width + x;
      if (ignoreMask?.[index]) continue;
      if (
        blendAlphaAndResidual(colorAt(pixels, index), background, foreground).alpha >=
        LINE_INK_ALPHA
      ) {
        rowInk++;
      }
    }
    if (rowInk > 0 && open === -1) open = y;
    if (rowInk === 0 && open !== -1) {
      if (y - open >= MIN_LINE_BAND_HEIGHT) bands.push({ top: open, bottom: y });
      open = -1;
    }
  }
  if (open !== -1 && window.bottom - open >= MIN_LINE_BAND_HEIGHT) {
    bands.push({ top: open, bottom: window.bottom });
  }
  return bands;
};

// インク画素 (alpha>=0.5) の 4 近傍連結成分数。ブロック内のグリフ片の
// 総数を近似する。幅優先ではなく単純スタックで十分な大きさの領域に限る
// (呼び出し側がテキストブロック規模に絞る前提)。
const inkComponentCount = (
  pixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  background: readonly number[],
  foreground: readonly number[],
  ignoreMask?: Uint8Array,
): number => {
  const w = window.right - window.left;
  const h = window.bottom - window.top;
  if (w <= 0 || h <= 0) return 0;
  const bw = Math.ceil(w / COMPONENT_DOWNSCALE);
  const bh = Math.ceil(h / COMPONENT_DOWNSCALE);
  const ink = new Uint8Array(bw * bh);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const index = (window.top + y) * width + window.left + x;
      if (ignoreMask?.[index]) continue;
      const { alpha, residual } = blendAlphaAndResidual(
        colorAt(pixels, index),
        background,
        foreground,
      );
      if (alpha >= 0.5 && residual <= 32) {
        ink[Math.floor(y / COMPONENT_DOWNSCALE) * bw + Math.floor(x / COMPONENT_DOWNSCALE)] = 1;
      }
    }
  }
  const visited = new Uint8Array(bw * bh);
  let count = 0;
  const stack: number[] = [];
  for (let start = 0; start < bw * bh; start++) {
    if (ink[start] === 0 || visited[start]) continue;
    let size = 0;
    stack.push(start);
    visited[start] = 1;
    while (stack.length > 0) {
      const i = stack.pop();
      if (i === undefined) break;
      size++;
      const y = Math.floor(i / bw);
      const x = i - y * bw;
      const neighbors = [
        x > 0 ? i - 1 : -1,
        x < bw - 1 ? i + 1 : -1,
        y > 0 ? i - bw : -1,
        y < bh - 1 ? i + bw : -1,
      ];
      for (const n of neighbors) {
        if (n >= 0 && ink[n] === 1 && visited[n] === 0) {
          visited[n] = 1;
          stack.push(n);
        }
      }
    }
    if (size >= MIN_COMPONENT_PIXELS) count++;
  }
  return count;
};

/**
 * テキストブロック全体に対して「同じ文字列が折り返しだけ変わった」を
 * 証明する分類。呼び出し側は隣接する差分 cluster を結合した窓を渡す
 * (行間をまたぐ移動があると cluster 単位では成分数がずれるため)。
 *
 * トポロジ拘束を持たない代わりに、ブロック内で保存される不変量を全て要求する:
 * 1. 両画像が共通の bg/fg トークンだけで構成される (有彩色・別トークンは拒否)
 * 2. 総インク量差が小さい (太さ違い・文字列置換は弾かれる)
 * 3. インク連結成分数が近い (別文字列・記号の増減は弾かれる)
 * 行バンド数は証拠にだけ残す。折り返しそのものが行数を変えうるので
 * 判定には使わない。
 */
const classifyInWindow = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  ignoreMask?: Uint8Array,
): TextReflowEvidence | undefined => {
  if (window.right - window.left < 3 || window.bottom - window.top < 3) {
    return undefined;
  }
  const background = resolveMatchingBackground(
    designPixels,
    screenshotPixels,
    width,
    window,
    ignoreMask,
  );
  if (!background) return undefined;
  const designForeground = foregroundExtreme(designPixels, width, window, background, ignoreMask);
  const screenshotForeground = foregroundExtreme(
    screenshotPixels,
    width,
    window,
    background,
    ignoreMask,
  );
  if (!designForeground || !screenshotForeground) return undefined;
  // 細い薄色文字では、同じトークンでも描画器の hinting で最深画素の
  // 明度が大きく変わる。明暗差そのものではなく、同じ背景から同じ向きの
  // 色軸へ乗るかで見る。反転・色相置換はここで弾き、分量差は後段の
  // 総インク量と成分数で弾く。
  if (!colorsShareRasterAxis(background, designForeground, screenshotForeground)) {
    return undefined;
  }
  if (
    !isOnAxisBlendWhenChanged(
      designPixels,
      screenshotPixels,
      width,
      window,
      background,
      background,
      designForeground,
      screenshotForeground,
      ignoreMask,
    )
  ) {
    return undefined;
  }
  const designInk = inkCoverage(
    designPixels,
    width,
    window,
    background,
    designForeground,
    ignoreMask,
  );
  const screenshotInk = inkCoverage(
    screenshotPixels,
    width,
    window,
    background,
    screenshotForeground,
    ignoreMask,
  );
  // 両側ともインク量0の窓は 0/0 で NaN になる。差が無いものとして0扱いにする。
  const inkDelta = Math.abs(designInk - screenshotInk) / Math.max(designInk, screenshotInk, 1e-9);
  // NaN は比較が常に false になり上限判定を素通りし、スキーマ検証で比較全体を落とす。
  if (!Number.isFinite(inkDelta) || inkDelta > MAX_REFLOW_INK_DELTA) return undefined;

  // 行バンド数は証拠として残すが判定には使わない。折り返し差そのものが
  // 行数を変えうる (同じ文字列が2行にも3行にも折り返される) ことと、
  // 窓下端が行の途中で切れると短い帯として数え損ねることの2点で、
  // 行数の一致は本質的な不変量ではない。文字列の置換・行の増減は
  // 連結成分数とインク量で弾く。
  const designLines = lineBands(
    designPixels,
    width,
    window,
    background,
    designForeground,
    ignoreMask,
  );
  const screenshotLines = lineBands(
    screenshotPixels,
    width,
    window,
    background,
    screenshotForeground,
    ignoreMask,
  );

  const designComponents = inkComponentCount(
    designPixels,
    width,
    window,
    background,
    designForeground,
    ignoreMask,
  );
  const screenshotComponents = inkComponentCount(
    screenshotPixels,
    width,
    window,
    background,
    screenshotForeground,
    ignoreMask,
  );
  // 両側とも成分0だと差は 0/0 = NaN になり、しきい値比較をすり抜ける。
  // 1成分だけの窓はテキストブロックの証明にならない。孤立した縦棒が
  // 同じ分量で動いただけでも折り返しと誤認されるため、キャレット専用の
  // 投影証明へ回す。
  if (designComponents < 2 || screenshotComponents < 2) return undefined;
  const componentDelta =
    Math.abs(designComponents - screenshotComponents) /
    Math.max(designComponents, screenshotComponents);
  if (componentDelta > MAX_COMPONENT_DELTA) {
    // 薄色本文では強インク閾値を割る AA 画素の位置だけで成分の切れ方が
    // 変わる。成分数が合わなくても、列方向インク投影の波形が水平移動を
    // 除いて一致するなら、同じ文字列の被覆差として証明できる。別文字列や
    // 太さ置換は投影の峰の並びと総インク量で崩れる。
    const projectionCorrelation = measureShiftedInkProjectionCorrelation(
      designPixels,
      screenshotPixels,
      width,
      window,
      background,
      designForeground,
      screenshotForeground,
      ignoreMask,
      32,
    );
    // 投影 fallback は行内の進行量差を見る物差しなので、行数の増減や
    // 総量差まで吸収しない。行またぎの折り返しは、従来どおり成分数が
    // 一致した経路だけで証明する。
    if (
      designLines.length !== screenshotLines.length ||
      inkDelta > 0.2 ||
      projectionCorrelation < CARET_MIN_PROJECTION_CORRELATION
    ) {
      return undefined;
    }
  }

  const changedPixelCount = countChangedPixels(
    designPixels,
    screenshotPixels,
    width,
    window,
    ignoreMask,
  );
  if (changedPixelCount === 0) return undefined;

  return {
    classification: "text-block-reflow",
    changedPixelCount,
    backgroundHex: toHex(background),
    foregroundHex: toHex(designForeground),
    inkCoverageDelta: inkDelta,
    designComponentCount: designComponents,
    screenshotComponentCount: screenshotComponents,
    designLineCount: designLines.length,
    screenshotLineCount: screenshotLines.length,
  };
};

interface CaretSignal {
  color: readonly number[];
  x: number;
  pixelCount: number;
}

const CARET_COLOR_TOLERANCE = 3;
const CARET_PIXEL_COLOR_TOLERANCE = 8;
const CARET_MIN_PIXELS = 8;
const CARET_MAX_ADVANCE_PX = 32;

const colorDistance = (a: readonly number[], b: readonly number[]): number =>
  Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));

// キャレットは文字色と別トークンで、テキスト本体の単一前景軸の検分を必ず
// 落とす。縦に細い彩度の高い芯だけを拾い、左右で色が一致することを先に
// 確かめる。横罫線と混ぜないため、差分 bbox の縦幅だけを見る。
const detectCaretSignal = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
): CaretSignal | undefined => {
  // 進行量差では対応するキャレットが差分片の外へ出る。証明窓ではなく
  // 探索だけは進行量差の上限まで広げ、片側だけの断片からでも縦棒を見つける。
  const left = Math.max(0, Math.floor(bbox.x) - CARET_MAX_ADVANCE_PX);
  const right = Math.min(width, Math.ceil(bbox.x + bbox.w) + CARET_MAX_ADVANCE_PX);
  const top = Math.max(0, Math.floor(bbox.y) - 2);
  const bottom = Math.min(height, Math.ceil(bbox.y + bbox.h) + 2);
  // 同色の罫線や枠線が窓に入っても、列ごとに数えれば横線は1-2画素にしか
  // ならない。キャレットは縦へ連続するので、列内の最頻色だけを候補にする。
  const counts = new Map<string, { color: number[]; x: number; count: number }>();
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const index = (y * width + x) * 4;
      const color = [pixels[index], pixels[index + 1], pixels[index + 2]];
      const maximum = Math.max(...color);
      const minimum = Math.min(...color);
      if (maximum - minimum < 40 || maximum < 100) continue;
      const key = `${x},${color.join(",")}`;
      const entry = counts.get(key) ?? { color, x, count: 0 };
      entry.count += 1;
      counts.set(key, entry);
    }
  }
  const best = [...counts.values()].sort((a, b) => b.count - a.count)[0];
  if (best === undefined || best.count < CARET_MIN_PIXELS) return undefined;
  let weightedX = 0;
  let pixelCount = 0;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const index = (y * width + x) * 4;
      const color = [pixels[index], pixels[index + 1], pixels[index + 2]];
      if (Math.abs(x - best.x) > 1) continue;
      if (colorDistance(color, best.color) > CARET_PIXEL_COLOR_TOLERANCE) continue;
      weightedX += x;
      pixelCount += 1;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  if (pixelCount < CARET_MIN_PIXELS || maxX - minX > 3 || maxY - minY < CARET_MIN_PIXELS) {
    return undefined;
  }
  return { color: best.color, x: weightedX / pixelCount, pixelCount };
};

const CARET_MASK_RADIUS_PX = 2.5;
const CARET_MIN_PROJECTION_CORRELATION = 0.75;
const CARET_PROJECTION_MAX_SHIFT_PX = 16;
const CARET_PROJECTION_MIN_SAMPLES = 24;

const measureShiftedInkProjectionCorrelation = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  background: readonly number[],
  designForeground: readonly number[],
  screenshotForeground: readonly number[],
  ignoreMask: Uint8Array | undefined,
  maxShiftPx: number,
): number => {
  const project = (pixels: Uint8ClampedArray, foreground: readonly number[]): number[] => {
    const projection: number[] = [];
    for (let x = window.left; x < window.right; x += 1) {
      let mass = 0;
      for (let y = window.top; y < window.bottom; y += 1) {
        const index = y * width + x;
        if (ignoreMask?.[index] === 1) continue;
        const { alpha, residual } = blendAlphaAndResidual(
          colorAt(pixels, index),
          background,
          foreground,
        );
        if (residual <= 32) mass += Math.min(1, Math.max(0, alpha));
      }
      projection.push(mass);
    }
    return projection;
  };
  const designProjection = project(designPixels, designForeground);
  const screenshotProjection = project(screenshotPixels, screenshotForeground);
  let best = 0;
  for (let shift = -maxShiftPx; shift <= maxShiftPx; shift += 1) {
    const designValues: number[] = [];
    const screenshotValues: number[] = [];
    for (let index = 0; index < designProjection.length; index += 1) {
      const screenshotIndex = index - shift;
      if (screenshotIndex < 0 || screenshotIndex >= screenshotProjection.length) continue;
      designValues.push(designProjection[index]);
      screenshotValues.push(screenshotProjection[screenshotIndex]);
    }
    if (designValues.length < CARET_PROJECTION_MIN_SAMPLES) continue;
    const designMean = designValues.reduce((sum, value) => sum + value, 0) / designValues.length;
    const screenshotMean =
      screenshotValues.reduce((sum, value) => sum + value, 0) / screenshotValues.length;
    let numerator = 0;
    let designVariance = 0;
    let screenshotVariance = 0;
    for (let index = 0; index < designValues.length; index += 1) {
      const designDelta = designValues[index] - designMean;
      const screenshotDelta = screenshotValues[index] - screenshotMean;
      numerator += designDelta * screenshotDelta;
      designVariance += designDelta * designDelta;
      screenshotVariance += screenshotDelta * screenshotDelta;
    }
    if (designVariance === 0 || screenshotVariance === 0) continue;
    best = Math.max(best, numerator / Math.sqrt(designVariance * screenshotVariance));
  }
  return best;
};

// キャレット差の証明では成分数を不変量に使わない。太さの出方が違うだけで
// グリフ片の切れ方が変わるためで、代わりに列方向インク投影の波形が
// 水平移動を除いて一致することを要求する。別文字列への置換は波形が崩れる。
const classifyCaretAdvanceInWindow = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  caretMask: Uint8Array,
): TextReflowEvidence | undefined => {
  if (window.right - window.left < 3 || window.bottom - window.top < 3) {
    return undefined;
  }
  const background = resolveMatchingBackground(
    designPixels,
    screenshotPixels,
    width,
    window,
    caretMask,
  );
  if (!background) return undefined;
  const designForeground = foregroundExtreme(designPixels, width, window, background, caretMask);
  const screenshotForeground = foregroundExtreme(
    screenshotPixels,
    width,
    window,
    background,
    caretMask,
  );
  if (!designForeground || !screenshotForeground) return undefined;
  // 細い薄色文字では、同じトークンでも描画器の hinting で最深画素の
  // 明度が大きく変わる。明暗差そのものではなく、同じ背景から同じ向きの
  // 色軸へ乗るかで見る。反転・色相置換はここで弾き、分量差は後段の
  // 総インク量と成分数で弾く。
  if (!colorsShareRasterAxis(background, designForeground, screenshotForeground)) {
    return undefined;
  }
  if (
    !isOnAxisBlend(designPixels, width, window, background, designForeground, caretMask) ||
    !isOnAxisBlend(screenshotPixels, width, window, background, screenshotForeground, caretMask)
  ) {
    return undefined;
  }
  const designInk = inkCoverage(
    designPixels,
    width,
    window,
    background,
    designForeground,
    caretMask,
  );
  const screenshotInk = inkCoverage(
    screenshotPixels,
    width,
    window,
    background,
    screenshotForeground,
    caretMask,
  );
  const inkDelta = Math.abs(designInk - screenshotInk) / Math.max(designInk, screenshotInk, 1e-9);
  if (!Number.isFinite(inkDelta) || inkDelta > MAX_REFLOW_INK_DELTA) return undefined;
  const correlation = measureShiftedInkProjectionCorrelation(
    designPixels,
    screenshotPixels,
    width,
    window,
    background,
    designForeground,
    screenshotForeground,
    caretMask,
    CARET_PROJECTION_MAX_SHIFT_PX,
  );
  if (correlation < CARET_MIN_PROJECTION_CORRELATION) return undefined;
  const designLines = lineBands(
    designPixels,
    width,
    window,
    background,
    designForeground,
    caretMask,
  );
  const screenshotLines = lineBands(
    screenshotPixels,
    width,
    window,
    background,
    screenshotForeground,
    caretMask,
  );
  const designComponents = inkComponentCount(
    designPixels,
    width,
    window,
    background,
    designForeground,
    caretMask,
  );
  const screenshotComponents = inkComponentCount(
    screenshotPixels,
    width,
    window,
    background,
    screenshotForeground,
    caretMask,
  );
  if (designComponents === 0 || screenshotComponents === 0) return undefined;
  const changedPixelCount = countChangedPixels(
    designPixels,
    screenshotPixels,
    width,
    window,
    caretMask,
  );
  if (changedPixelCount === 0) return undefined;
  return {
    classification: "text-block-reflow",
    changedPixelCount,
    backgroundHex: toHex(background),
    foregroundHex: toHex(designForeground),
    inkCoverageDelta: inkDelta,
    designComponentCount: designComponents,
    screenshotComponentCount: screenshotComponents,
    designLineCount: designLines.length,
    screenshotLineCount: screenshotLines.length,
  };
};

const buildCaretMask = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  window: RasterWindow,
  designCaret: CaretSignal,
  screenshotCaret: CaretSignal,
  ignoreMask?: Uint8Array,
): Uint8Array => {
  const mask =
    ignoreMask === undefined ? new Uint8Array(width * height) : Uint8Array.from(ignoreMask);
  for (let y = window.top; y < window.bottom; y += 1) {
    for (let x = window.left; x < window.right; x += 1) {
      // キャレットの色味だけで窓全体を外すと、同じ色相の装飾や本文まで
      // 証拠から消える。外すのは検出した縦棒の列とその AA が届く近傍だけに限る。
      if (
        Math.abs(x - designCaret.x) > CARET_MASK_RADIUS_PX &&
        Math.abs(x - screenshotCaret.x) > CARET_MASK_RADIUS_PX
      ) {
        continue;
      }
      const index = (y * width + x) * 4;
      const designColor = [designPixels[index], designPixels[index + 1], designPixels[index + 2]];
      const screenshotColor = [
        screenshotPixels[index],
        screenshotPixels[index + 1],
        screenshotPixels[index + 2],
      ];
      // AA 画素は芯の色から白側へ大きく薄まる。色距離で追うと薄い縁を
      // 取りこぼすため、キャレット色の支配チャネルが残る画素まで外す。
      const matchesCaretHue = (
        color: readonly number[],
        caretColor: readonly number[],
      ): boolean => {
        const dominant = caretColor.indexOf(Math.max(...caretColor));
        const others = [0, 1, 2].filter((channel) => channel !== dominant);
        return color[dominant] > color[others[0]] + 8 && color[dominant] > color[others[1]] + 8;
      };
      if (
        colorDistance(designColor, designCaret.color) <= CARET_PIXEL_COLOR_TOLERANCE ||
        colorDistance(screenshotColor, screenshotCaret.color) <= CARET_PIXEL_COLOR_TOLERANCE ||
        matchesCaretHue(designColor, designCaret.color) ||
        matchesCaretHue(screenshotColor, screenshotCaret.color)
      ) {
        mask[y * width + x] = 1;
      }
    }
  }
  return mask;
};

const HORIZONTAL_INK_MIN_CORRELATION = 0.9;
const HORIZONTAL_INK_MAX_MASS_DELTA = 0.2;
const HORIZONTAL_INK_MIN_SHIFT_PX = 5;
const HORIZONTAL_INK_MAX_SHIFT_PX = 32;
const HORIZONTAL_INK_MIN_PIXELS = 24;
const HORIZONTAL_INK_CONTRAST = 32;
const HORIZONTAL_INK_MAX_LUMINANCE_DELTA = 48;
const HORIZONTAL_INK_MIN_ALIGNED_COLOR_COLUMNS = 4;
const HORIZONTAL_INK_MAX_MEAN_ALIGNED_COLOR_DISTANCE = 32;
const HORIZONTAL_INK_MAX_P90_ALIGNED_COLOR_DISTANCE = 64;

interface BinaryInkMeasurement {
  projection: number[];
  inkMask: Uint8Array;
  inkPixelCount: number;
  meanInkColor: [number, number, number];
  meanBackgroundColor: [number, number, number];
  componentCount: number;
  lineCount: number;
}

// 混色の pill やアイコン付き行では、単一の bg→fg 軸そのものが成立しない。
// それでも行へ絞れば「暗いインクの列方向波形」は色モデルへ依存せず比較できる。
// 色分布と総量を別途拘束し、波形が大きな平行移動を除いて一致する時だけ使う。
const measureBinaryInk = (
  pixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  ignoreMask: Uint8Array | undefined,
): BinaryInkMeasurement | undefined => {
  const luminanceSums: number[] = [];
  for (let y = window.top; y < window.bottom; y += 1) {
    for (let x = window.left; x < window.right; x += 1) {
      const index = y * width + x;
      if (ignoreMask?.[index] === 1) continue;
      const offset = index * 4;
      luminanceSums.push(pixels[offset] + pixels[offset + 1] + pixels[offset + 2]);
    }
  }
  if (luminanceSums.length < HORIZONTAL_INK_MIN_PIXELS) return undefined;
  // 画素ごとの平均値配列を作ると大窓で確保と除算が重複する。輝度は
  // RGB 和の 1/3 なので、百分位の順序は和だけで決まる。
  luminanceSums.sort((a, b) => a - b);
  const backgroundLuminance = luminanceSums[Math.floor(luminanceSums.length * 0.9)] / 3;
  const inkThreshold = backgroundLuminance - HORIZONTAL_INK_CONTRAST;
  const localWidth = window.right - window.left;
  const localHeight = window.bottom - window.top;
  const ink = new Uint8Array(localWidth * localHeight);
  const projection = Array.from({ length: localWidth }, () => 0);
  const rowHasInk = Array.from({ length: localHeight }, () => false);
  const inkSum = [0, 0, 0];
  const backgroundSum = [0, 0, 0];
  let inkPixelCount = 0;
  let backgroundPixelCount = 0;
  for (let y = 0; y < localHeight; y += 1) {
    for (let x = 0; x < localWidth; x += 1) {
      const imageX = window.left + x;
      const imageY = window.top + y;
      const index = imageY * width + imageX;
      if (ignoreMask?.[index] === 1) continue;
      const offset = index * 4;
      const red = pixels[offset];
      const green = pixels[offset + 1];
      const blue = pixels[offset + 2];
      const luminance = (red + green + blue) / 3;
      if (luminance < inkThreshold) {
        ink[y * localWidth + x] = 1;
        projection[x] += 1;
        rowHasInk[y] = true;
        inkPixelCount += 1;
        inkSum[0] += red;
        inkSum[1] += green;
        inkSum[2] += blue;
      } else {
        backgroundPixelCount += 1;
        backgroundSum[0] += red;
        backgroundSum[1] += green;
        backgroundSum[2] += blue;
      }
    }
  }
  if (inkPixelCount < HORIZONTAL_INK_MIN_PIXELS || backgroundPixelCount === 0) return undefined;
  const visited = new Uint8Array(ink.length);
  const stack: number[] = [];
  const components: { points: number[]; width: number; height: number }[] = [];
  for (let start = 0; start < ink.length; start++) {
    if (ink[start] === 0 || visited[start] === 1) continue;
    const points: number[] = [];
    let minX = localWidth;
    let maxX = 0;
    let minY = localHeight;
    let maxY = 0;
    stack.push(start);
    visited[start] = 1;
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined) break;
      points.push(current);
      const y = Math.floor(current / localWidth);
      const x = current - y * localWidth;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      if (x > 0 && ink[current - 1] === 1 && visited[current - 1] === 0) {
        visited[current - 1] = 1;
        stack.push(current - 1);
      }
      if (x < localWidth - 1 && ink[current + 1] === 1 && visited[current + 1] === 0) {
        visited[current + 1] = 1;
        stack.push(current + 1);
      }
      if (y > 0 && ink[current - localWidth] === 1 && visited[current - localWidth] === 0) {
        visited[current - localWidth] = 1;
        stack.push(current - localWidth);
      }
      if (
        y < localHeight - 1 &&
        ink[current + localWidth] === 1 &&
        visited[current + localWidth] === 0
      ) {
        visited[current + localWidth] = 1;
        stack.push(current + localWidth);
      }
    }
    if (points.length >= 3) {
      components.push({ points, width: maxX - minX + 1, height: maxY - minY + 1 });
    }
  }
  // 写真やカード縁はテキストと同じ暗さを持つが、進行量差では動かない。
  // 波形は行内グリフだけで作る。写真の連結した暗部・長い枠線を外さないと、
  // 静止した大成分が移動した文字列の峰を埋めてしまう。
  const textProjection = Array.from({ length: localWidth }, () => 0);
  const textRowHasInk = Array.from({ length: localHeight }, () => false);
  const textInkSum = [0, 0, 0];
  let textInkPixelCount = 0;
  let componentCount = 0;
  for (const component of components) {
    if (
      component.points.length > 200 ||
      component.width > 32 ||
      component.height < 4 ||
      component.height > 24
    ) {
      continue;
    }
    componentCount += 1;
    for (const point of component.points) {
      const y = Math.floor(point / localWidth);
      const x = point - y * localWidth;
      const imageIndex = (window.top + y) * width + window.left + x;
      const offset = imageIndex * 4;
      textProjection[x] += 1;
      textRowHasInk[y] = true;
      textInkPixelCount += 1;
      for (let channel = 0; channel < 3; channel++) textInkSum[channel] += pixels[offset + channel];
    }
  }
  if (textInkPixelCount < HORIZONTAL_INK_MIN_PIXELS) return undefined;
  let lineCount = 0;
  let inLine = false;
  for (const hasInk of textRowHasInk) {
    if (hasInk && !inLine) lineCount += 1;
    inLine = hasInk;
  }
  return {
    projection: textProjection,
    inkMask: ink,
    inkPixelCount: textInkPixelCount,
    meanInkColor: [
      textInkSum[0] / textInkPixelCount,
      textInkSum[1] / textInkPixelCount,
      textInkSum[2] / textInkPixelCount,
    ],
    meanBackgroundColor: [
      backgroundSum[0] / backgroundPixelCount,
      backgroundSum[1] / backgroundPixelCount,
      backgroundSum[2] / backgroundPixelCount,
    ],
    componentCount,
    lineCount,
  };
};

const correlateProjectionsAtShift = (
  designProjection: readonly number[],
  screenshotProjection: readonly number[],
  shift: number,
): { correlation: number; samples: number } => {
  const designValues: number[] = [];
  const screenshotValues: number[] = [];
  for (let index = 0; index < designProjection.length; index += 1) {
    const screenshotIndex = index - shift;
    if (screenshotIndex < 0 || screenshotIndex >= screenshotProjection.length) continue;
    designValues.push(designProjection[index]);
    screenshotValues.push(screenshotProjection[screenshotIndex]);
  }
  if (designValues.length === 0) return { correlation: 0, samples: 0 };
  const designMean = designValues.reduce((sum, value) => sum + value, 0) / designValues.length;
  const screenshotMean =
    screenshotValues.reduce((sum, value) => sum + value, 0) / screenshotValues.length;
  let numerator = 0;
  let designVariance = 0;
  let screenshotVariance = 0;
  for (let index = 0; index < designValues.length; index += 1) {
    const designDelta = designValues[index] - designMean;
    const screenshotDelta = screenshotValues[index] - screenshotMean;
    numerator += designDelta * screenshotDelta;
    designVariance += designDelta * designDelta;
    screenshotVariance += screenshotDelta * screenshotDelta;
  }
  if (designVariance === 0 || screenshotVariance === 0) {
    return { correlation: 0, samples: designValues.length };
  }
  return {
    correlation: numerator / Math.sqrt(designVariance * screenshotVariance),
    samples: designValues.length,
  };
};

const inkMeanChroma = (color: readonly [number, number, number]): [number, number, number] => {
  const mean = (color[0] + color[1] + color[2]) / 3;
  const chroma: [number, number, number] = [color[0] - mean, color[1] - mean, color[2] - mean];
  const length = Math.hypot(chroma[0], chroma[1], chroma[2]);
  return length === 0 ? [0, 0, 0] : [chroma[0] / length, chroma[1] / length, chroma[2] / length];
};

const meanInkColorInColumn = (
  pixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  measurement: BinaryInkMeasurement,
  x: number,
): [number, number, number] | undefined => {
  const localWidth = window.right - window.left;
  const sum = [0, 0, 0];
  let count = 0;
  for (let y = 0; y < window.bottom - window.top; y += 1) {
    if (measurement.inkMask[y * localWidth + x] === 0) continue;
    const offset = ((window.top + y) * width + window.left + x) * 4;
    for (let channel = 0; channel < 3; channel++) sum[channel] += pixels[offset + channel];
    count += 1;
  }
  return count === 0 ? undefined : [sum[0] / count, sum[1] / count, sum[2] / count];
};

const channelDistance = (first: readonly number[], second: readonly number[]): number =>
  Math.max(
    Math.abs(first[0] - second[0]),
    Math.abs(first[1] - second[1]),
    Math.abs(first[2] - second[2]),
  );

const meanInkColorInColumnPairs = (
  pixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  measurement: BinaryInkMeasurement,
  columnPairs: readonly (readonly [number, number])[],
  side: 0 | 1,
): [number, number, number] | undefined => {
  const localWidth = window.right - window.left;
  const sum = [0, 0, 0];
  let count = 0;
  for (const pair of columnPairs) {
    const x = pair[side];
    for (let y = 0; y < window.bottom - window.top; y += 1) {
      if (measurement.inkMask[y * localWidth + x] === 0) continue;
      const offset = ((window.top + y) * width + window.left + x) * 4;
      for (let channel = 0; channel < 3; channel++) sum[channel] += pixels[offset + channel];
      count += 1;
    }
  }
  return count === 0 ? undefined : [sum[0] / count, sum[1] / count, sum[2] / count];
};

const classifyHorizontalInkTranslationInWindow = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  ignoreMask: Uint8Array | undefined,
): TextReflowEvidence | undefined => {
  const design = measureBinaryInk(designPixels, width, window, ignoreMask);
  const screenshot = measureBinaryInk(screenshotPixels, width, window, ignoreMask);
  if (!design || !screenshot) return undefined;
  const massDelta =
    Math.abs(design.inkPixelCount - screenshot.inkPixelCount) /
    Math.max(design.inkPixelCount, screenshot.inkPixelCount);
  if (massDelta > HORIZONTAL_INK_MAX_MASS_DELTA) return undefined;
  let best: { shift: number; correlation: number } | undefined;
  for (let shift = -HORIZONTAL_INK_MAX_SHIFT_PX; shift <= HORIZONTAL_INK_MAX_SHIFT_PX; shift += 1) {
    if (Math.abs(shift) < HORIZONTAL_INK_MIN_SHIFT_PX) continue;
    const { correlation, samples } = correlateProjectionsAtShift(
      design.projection,
      screenshot.projection,
      shift,
    );
    if (samples < CARET_PROJECTION_MIN_SAMPLES) continue;
    if (!best || correlation > best.correlation) best = { shift, correlation };
  }
  if (!best || best.correlation < HORIZONTAL_INK_MIN_CORRELATION) return undefined;
  // 窓は差分片中心なので、行頭のアイコンを片側だけ切り落とすことがある。
  // 色の一致は平行移動後に重なる列だけで見る。全体平均だと、切り落としで
  // 片側へ残った緑アイコンを色置換と誤認する。
  const columnPairs: (readonly [number, number])[] = [];
  const localWidth = window.right - window.left;
  for (let designX = 0; designX < localWidth; designX += 1) {
    const screenshotX = designX - best.shift;
    if (screenshotX < 0 || screenshotX >= localWidth) continue;
    if (design.projection[designX] === 0 || screenshot.projection[screenshotX] === 0) continue;
    columnPairs.push([designX, screenshotX]);
  }
  const alignedDesignColor = meanInkColorInColumnPairs(
    designPixels,
    width,
    window,
    design,
    columnPairs,
    0,
  );
  const alignedScreenshotColor = meanInkColorInColumnPairs(
    screenshotPixels,
    width,
    window,
    screenshot,
    columnPairs,
    1,
  );
  if (!alignedDesignColor || !alignedScreenshotColor) return undefined;
  const alignedColorDistances: number[] = [];
  for (const pair of columnPairs) {
    const designColumnColor = meanInkColorInColumn(designPixels, width, window, design, pair[0]);
    const screenshotColumnColor = meanInkColorInColumn(
      screenshotPixels,
      width,
      window,
      screenshot,
      pair[1],
    );
    if (!designColumnColor || !screenshotColumnColor) continue;
    alignedColorDistances.push(channelDistance(designColumnColor, screenshotColumnColor));
  }
  // 全体の平均色は、同じ面積の色を場所ごと入れ替えても変わらない。
  // 進行量差の証明は平行移動後の同じ列に同じ色があることを意味するので、
  // 列ごとの色距離も見る。照合できた列が少なすぎる窓では証明しない。
  if (alignedColorDistances.length < HORIZONTAL_INK_MIN_ALIGNED_COLOR_COLUMNS) return undefined;
  const meanAlignedColorDistance =
    alignedColorDistances.reduce((sum, value) => sum + value, 0) / alignedColorDistances.length;
  const sortedAlignedColorDistances = [...alignedColorDistances].sort((a, b) => a - b);
  const p90AlignedColorDistance =
    sortedAlignedColorDistances[Math.floor(sortedAlignedColorDistances.length * 0.9)] ??
    sortedAlignedColorDistances[sortedAlignedColorDistances.length - 1];
  if (
    meanAlignedColorDistance > HORIZONTAL_INK_MAX_MEAN_ALIGNED_COLOR_DISTANCE ||
    p90AlignedColorDistance > HORIZONTAL_INK_MAX_P90_ALIGNED_COLOR_DISTANCE
  ) {
    return undefined;
  }
  const designChroma = inkMeanChroma(alignedDesignColor);
  const screenshotChroma = inkMeanChroma(alignedScreenshotColor);
  const chromaCosine =
    designChroma[0] * screenshotChroma[0] +
    designChroma[1] * screenshotChroma[1] +
    designChroma[2] * screenshotChroma[2];
  const chromaMagnitudeOf = (color: readonly [number, number, number]): number => {
    const mean = (color[0] + color[1] + color[2]) / 3;
    return Math.hypot(color[0] - mean, color[1] - mean, color[2] - mean);
  };
  const designChromaMagnitude = chromaMagnitudeOf(alignedDesignColor);
  const screenshotChromaMagnitude = chromaMagnitudeOf(alignedScreenshotColor);
  const eitherAchromatic =
    designChromaMagnitude < SHAPELESS_ACHROMATIC_CHROMA ||
    screenshotChromaMagnitude < SHAPELESS_ACHROMATIC_CHROMA;
  if (eitherAchromatic) {
    if (
      designChromaMagnitude >= SHAPELESS_ACHROMATIC_CHROMA ||
      screenshotChromaMagnitude >= SHAPELESS_ACHROMATIC_CHROMA
    ) {
      return undefined;
    }
  } else if (chromaCosine < 0.75) {
    return undefined;
  }
  const luminanceDelta = Math.abs(
    (alignedDesignColor[0] + alignedDesignColor[1] + alignedDesignColor[2]) / 3 -
      (alignedScreenshotColor[0] + alignedScreenshotColor[1] + alignedScreenshotColor[2]) / 3,
  );
  if (luminanceDelta > HORIZONTAL_INK_MAX_LUMINANCE_DELTA) return undefined;
  const changedPixelCount = countChangedPixels(
    designPixels,
    screenshotPixels,
    width,
    window,
    ignoreMask,
  );
  if (changedPixelCount === 0) return undefined;
  return {
    classification: "text-block-reflow",
    changedPixelCount,
    backgroundHex: toHex(design.meanBackgroundColor.map((value) => Math.round(value))),
    foregroundHex: toHex(alignedDesignColor.map((value) => Math.round(value))),
    inkCoverageDelta: massDelta,
    designComponentCount: design.componentCount,
    screenshotComponentCount: screenshot.componentCount,
    designLineCount: design.lineCount,
    screenshotLineCount: screenshot.lineCount,
  };
};

const SHAPELESS_ACHROMATIC_CHROMA = 8;

const CARET_HORIZONTAL_WINDOW_PADDINGS = [16, 32] as const;
const CARET_VERTICAL_WINDOW_PADDINGS = [8, 12] as const;

export const classifyTextReflow = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  ignoreMask?: Uint8Array,
): TextReflowEvidence | undefined => {
  const designCaret = detectCaretSignal(designPixels, width, height, bbox);
  const screenshotCaret = detectCaretSignal(screenshotPixels, width, height, bbox);
  const caretAdvance =
    designCaret !== undefined &&
    screenshotCaret !== undefined &&
    colorDistance(designCaret.color, screenshotCaret.color) <= CARET_COLOR_TOLERANCE &&
    Math.abs(designCaret.x - screenshotCaret.x) >= 1 &&
    Math.abs(designCaret.x - screenshotCaret.x) <= CARET_MAX_ADVANCE_PX;

  for (const padding of REFLOW_WINDOW_PADDINGS) {
    const window: RasterWindow = {
      left: Math.max(0, Math.floor(bbox.x) - padding),
      top: Math.max(0, Math.floor(bbox.y) - padding),
      right: Math.min(width, Math.ceil(bbox.x + bbox.w) + padding),
      bottom: Math.min(height, Math.ceil(bbox.y + bbox.h) + padding),
    };
    const evidence = classifyInWindow(designPixels, screenshotPixels, width, window, ignoreMask);
    if (evidence) return evidence;
    if (!caretAdvance || designCaret === undefined || screenshotCaret === undefined) continue;
    // フォントの進行量差で動いたキャレットは文字本体ではない。キャレット色を
    // 採点窓から外した上で、周囲の文字列が従来どおりインク量・成分数の不変量を
    // 満たす時だけ通す。文字列の置換はここで残り、32px を越える移動は受けない。
    const caretMask = buildCaretMask(
      designPixels,
      screenshotPixels,
      width,
      height,
      window,
      designCaret,
      screenshotCaret,
      ignoreMask,
    );
    const caretEvidence = classifyCaretAdvanceInWindow(
      designPixels,
      screenshotPixels,
      width,
      window,
      caretMask,
    );
    if (caretEvidence) return caretEvidence;
  }
  for (const padding of HORIZONTAL_ADVANCE_WINDOW_PADDINGS) {
    const window: RasterWindow = {
      left: Math.max(0, Math.floor(bbox.x) - padding.horizontal),
      top: Math.max(0, Math.floor(bbox.y) - padding.vertical),
      right: Math.min(width, Math.ceil(bbox.x + bbox.w) + padding.horizontal),
      bottom: Math.min(height, Math.ceil(bbox.y + bbox.h) + padding.vertical),
    };
    const evidence = classifyInWindow(designPixels, screenshotPixels, width, window, ignoreMask);
    if (evidence) return evidence;
    const inkTranslation = classifyHorizontalInkTranslationInWindow(
      designPixels,
      screenshotPixels,
      width,
      window,
      ignoreMask,
    );
    if (inkTranslation) return inkTranslation;
  }
  if (!caretAdvance || designCaret === undefined || screenshotCaret === undefined) {
    return undefined;
  }
  // 入力枠はキャレットと同じ色であることが多い。正方形へ広げると枠線まで
  // 混ざって単一前景軸を壊すが、波形の証明には横方向の文脈だけが要る。
  // 縦はグリフ行へ留め、横だけ対応キャレットと進行量差を含む窓を試す。
  for (const verticalPadding of CARET_VERTICAL_WINDOW_PADDINGS) {
    for (const horizontalPadding of CARET_HORIZONTAL_WINDOW_PADDINGS) {
      const window: RasterWindow = {
        left: Math.max(0, Math.floor(bbox.x) - horizontalPadding),
        top: Math.max(0, Math.floor(bbox.y) - verticalPadding),
        right: Math.min(width, Math.ceil(bbox.x + bbox.w) + horizontalPadding),
        bottom: Math.min(height, Math.ceil(bbox.y + bbox.h) + verticalPadding),
      };
      const caretMask = buildCaretMask(
        designPixels,
        screenshotPixels,
        width,
        height,
        window,
        designCaret,
        screenshotCaret,
        ignoreMask,
      );
      const caretEvidence = classifyCaretAdvanceInWindow(
        designPixels,
        screenshotPixels,
        width,
        window,
        caretMask,
      );
      if (caretEvidence) return caretEvidence;
    }
  }
  return undefined;
};
