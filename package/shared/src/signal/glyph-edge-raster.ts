import { deltaE2000, srgbToLab } from "./delta-e-2000.js";
import { computeShiftTolerantHausdorff } from "./hausdorff.js";
import { selfNccPlane } from "./self-ncc-plane.js";

import type { DiffBoundingBox } from "../type.js";

export interface GlyphEdgeRasterEvidence {
  classification: "glyph-edge-rasterization";
  changedPixelCount: number;
  sharedCorePixelCount: number;
  backgroundHex: string;
  // 片側だけ色管理・半透明合成で背景がずれる細ストローク証明では、
  // screenshot 側の正規化背景を併記する。共通背景の証明では省略する。
  screenshotBackgroundHex?: string;
  foregroundHex: string;
}

const HALO_PX = 2;
const CHANNEL_TOLERANCE = 1;
// 背景色の一致判定だけは±4chまで許す。前景のピクセル一致とブレンド
//      検証は CHANNEL_TOLERANCE=1 のまま厳格に行う。実際の色トークン違いは
//      Δ5以上で発生するが、同トークンのグラデーションは端点スパンや補間
//      実装の差で同じ場所が±3-4chずれることがある (white→#EFF8F2 系)。
const BACKGROUND_CHANNEL_TOLERANCE = 4;
// クロス画像の背景一致だけは画素値ではなく知覚差で見る。半透明面や色管理の
// 丸めで同じ背景が数chずれても、ΔE2000 が critical 閾値 2 へ届かない限り
// そのずれ自体は別 issue にならない。2 へ近いずれを証明の中へ隠さないよう、
// 安全側の 1.8 で止める。
const BACKGROUND_PERCEPTIBLE_TOLERANCE = 1.8;
const backgroundsMatch = (a: readonly number[], b: readonly number[]): boolean =>
  deltaE2000(srgbToLab(a[0], a[1], a[2]), srgbToLab(b[0], b[1], b[2])) <=
  BACKGROUND_PERCEPTIBLE_TOLERANCE;
// 支配被覆の下限は0.3。二値化した上で最頻ビンが3割を占めれば支配色と
//      呼べる。細いグリフが縁リングまで食い込む密テキスト帯では0.4だと
//      系統的にリング被覆を割り込んで「背景なし」誤判定になる。
const MIN_BACKGROUND_COVERAGE = 0.3;
export const MIN_FOREGROUND_CONTRAST = 64;
const CORE_ALPHA = 0.85;
const EDGE_ALPHA_MIN = 0.02;
const EDGE_ALPHA_MAX = 0.98;
const MAX_BLEND_RESIDUAL = 10;

export const colorAt = (
  pixels: Uint8ClampedArray,
  pixelIndex: number,
): [number, number, number] => {
  const offset = pixelIndex * 4;
  return [pixels[offset], pixels[offset + 1], pixels[offset + 2]];
};

// 窓内画素をずらして読むための整数オフセット。細いストロークが 1px ずれて
// 描かれた実測差を「別内容物の差」と分けるため、撮影側のサンプル位置を
// ずらして突き合わせる経路で使う。範囲外に出た画素はサンプルから外す。
export interface PixelOffset {
  dx: number;
  dy: number;
}

const NO_OFFSET: PixelOffset = { dx: 0, dy: 0 };

// オフセット先が画像内にある画素だけを舐めるための添字解決。
// pixels の長さから高さを復元する (呼び出し側は既に width/height で窓を
// クリップしているので、オフセット分だけがはみ出しうる)。
const shiftedIndex = (
  pixels: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
  offset: PixelOffset | undefined,
): number => {
  if (offset === undefined || (offset.dx === 0 && offset.dy === 0)) {
    return y * width + x;
  }
  const sx = x + offset.dx;
  const sy = y + offset.dy;
  const height = pixels.length / (width * 4);
  if (sx < 0 || sx >= width || sy < 0 || sy >= height) return -1;
  return sy * width + sx;
};

export const colorKey = (color: readonly number[]): string => `${color[0]},${color[1]},${color[2]}`;

export const toHex = (color: readonly number[]): string =>
  `#${color
    .map((channel) => channel.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase()}`;

export const maxChannelDelta = (a: readonly number[], b: readonly number[]): number =>
  Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));

const squaredDistance = (a: readonly number[], b: readonly number[]): number =>
  (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

// なぜ量子化するか: 実機/Skia 由来のスクリーンショットの背景には
//      ±1-2ch の微細なディザが混入することが多い。完全一致で集計すると
//      支配色の支持率が40%前後へ割れて「背景なし」と誤判定するため
//      偶数ビンへ畳んで数える。代表色はビン内の実色平均を使う。
const BACKGROUND_BIN = 2;
const BACKGROUND_CHANNEL_BIN_COUNT = Math.floor(255 / BACKGROUND_BIN) + 1;

interface ColorSupport {
  color: [number, number, number];
  coverage: number;
}

const dominantColors = (
  pixels: Uint8ClampedArray,
  width: number,
  left: number,
  top: number,
  right: number,
  bottom: number,
  borderOnly: boolean,
  ignoreMask?: Uint8Array,
  pixelOffset?: PixelOffset,
): ColorSupport[] => {
  // 画素ごとの文字列 key と一時配列は、証明候補を複数回舐める経路で
  // dominantColors が全体の律速になった。同じ量子化写像を整数 key で行い、
  // 集計は in-place に畳む。
  const counts = new Map<number, { sum: [number, number, number]; count: number }>();
  let sampleCount = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      if (borderOnly && x !== left && x !== right - 1 && y !== top && y !== bottom - 1) continue;
      const pixelIndex = y * width + x;
      if (ignoreMask?.[pixelIndex]) continue;
      const sourceIndex = shiftedIndex(pixels, width, x, y, pixelOffset);
      if (sourceIndex < 0 || ignoreMask?.[sourceIndex]) continue;
      const offset = sourceIndex * 4;
      const red = pixels[offset];
      const green = pixels[offset + 1];
      const blue = pixels[offset + 2];
      const key =
        (Math.floor(red / BACKGROUND_BIN) * BACKGROUND_CHANNEL_BIN_COUNT +
          Math.floor(green / BACKGROUND_BIN)) *
          BACKGROUND_CHANNEL_BIN_COUNT +
        Math.floor(blue / BACKGROUND_BIN);
      const current = counts.get(key);
      if (current) {
        current.sum[0] += red;
        current.sum[1] += green;
        current.sum[2] += blue;
        current.count += 1;
      } else {
        counts.set(key, { sum: [red, green, blue], count: 1 });
      }
      sampleCount++;
    }
  }
  if (sampleCount === 0) return [];
  return [...counts.values()]
    .sort((a, b) => b.count - a.count)
    .map((entry) => ({
      color: [
        Math.round(entry.sum[0] / entry.count),
        Math.round(entry.sum[1] / entry.count),
        Math.round(entry.sum[2] / entry.count),
      ],
      coverage: entry.count / sampleCount,
    }));
};

const dominantColor = (
  pixels: Uint8ClampedArray,
  width: number,
  left: number,
  top: number,
  right: number,
  bottom: number,
  borderOnly: boolean,
  ignoreMask?: Uint8Array,
  pixelOffset?: PixelOffset,
): ColorSupport | undefined =>
  dominantColors(pixels, width, left, top, right, bottom, borderOnly, ignoreMask, pixelOffset)[0];

export const blendAlphaAndResidual = (
  color: readonly number[],
  background: readonly number[],
  foreground: readonly number[],
): { alpha: number; residual: number } => {
  const axisR = foreground[0] - background[0];
  const axisG = foreground[1] - background[1];
  const axisB = foreground[2] - background[2];
  const denominator = axisR ** 2 + axisG ** 2 + axisB ** 2;
  const relativeR = color[0] - background[0];
  const relativeG = color[1] - background[1];
  const relativeB = color[2] - background[2];
  const alpha =
    denominator === 0
      ? 0
      : (relativeR * axisR + relativeG * axisG + relativeB * axisB) / denominator;
  const projectedR = background[0] + alpha * axisR;
  const projectedG = background[1] + alpha * axisG;
  const projectedB = background[2] + alpha * axisB;
  const residualR = color[0] - projectedR;
  const residualG = color[1] - projectedG;
  const residualB = color[2] - projectedB;
  return {
    alpha,
    residual: Math.sqrt(residualR ** 2 + residualG ** 2 + residualB ** 2),
  };
};

export interface RasterWindow {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const resolveRasterWindow = (
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  halo: number = HALO_PX,
): RasterWindow | undefined => {
  const window = {
    left: Math.max(0, Math.floor(bbox.x) - halo),
    top: Math.max(0, Math.floor(bbox.y) - halo),
    right: Math.min(width, Math.ceil(bbox.x + bbox.w) + halo),
    bottom: Math.min(height, Math.ceil(bbox.y + bbox.h) + halo),
  };
  return window.right - window.left >= 3 && window.bottom - window.top >= 3 ? window : undefined;
};

// 背景の支配推定は縁リングが第一候補だが、グリフがリングを占めると
//      前景色が支配として返ってしまう。真の背景は窓全体でも支配的な
//      はずなので、リング支配は窓全体支配と色が一致する時だけ採用し、
//      それ以外では窓全体支配に退く (被覆が足りなければ推定自体を捨てる)。
const MIN_FULLWINDOW_BACKGROUND_COVERAGE = 0.4;

export const resolveMatchingBackground = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  ignoreMask?: Uint8Array,
  shotOffset?: PixelOffset,
): [number, number, number] | undefined => {
  const args = [width, window.left, window.top, window.right, window.bottom] as const;
  const crossMatch = (
    design: { color: [number, number, number]; coverage: number } | undefined,
    screenshot: { color: [number, number, number]; coverage: number } | undefined,
    minCoverage: number,
  ): [number, number, number] | undefined => {
    if (!design || !screenshot) return undefined;
    if (design.coverage < minCoverage || screenshot.coverage < minCoverage) {
      return undefined;
    }
    return backgroundsMatch(design.color, screenshot.color) ? design.color : undefined;
  };
  const designRing = dominantColor(designPixels, ...args, true, ignoreMask);
  const screenshotRing = dominantColor(screenshotPixels, ...args, true, ignoreMask, shotOffset);
  // 窓全体の支配色は単一候補でも上位色一覧でも同じ集計である。
  // 単一候補が合わなかった後で舐め直すと、証明1回ごとに大きい窓を二重走査する。
  const designCandidates = dominantColors(designPixels, ...args, false, ignoreMask);
  const screenshotCandidates = dominantColors(
    screenshotPixels,
    ...args,
    false,
    ignoreMask,
    shotOffset,
  );
  const designWindow = designCandidates[0];
  const screenshotWindow = screenshotCandidates[0];
  const ringSupported =
    designRing &&
    designWindow &&
    screenshotRing &&
    screenshotWindow &&
    maxChannelDelta(designRing.color, designWindow.color) <= BACKGROUND_CHANNEL_TOLERANCE &&
    maxChannelDelta(screenshotRing.color, screenshotWindow.color) <= BACKGROUND_CHANNEL_TOLERANCE;
  const ring = ringSupported
    ? crossMatch(designRing, screenshotRing, MIN_BACKGROUND_COVERAGE)
    : undefined;
  if (ring) return ring;
  const fullWindow = crossMatch(designWindow, screenshotWindow, MIN_FULLWINDOW_BACKGROUND_COVERAGE);
  if (fullWindow) return fullWindow;

  // 角丸カードの縁やアイコン帯では、白い外側と淡色の内側が同じ窓へ入る。
  // 1px の被覆差だけで最頻色が外白/内色へ入れ替わると、単一の最頻色どうしは
  // 一致せず証明自体が止まる。実際の背景は両側で有意に残っているので、
  // 上位色の中から両側に共通する色を、弱い側の支持率が大きい順に選ぶ。
  // 上位色にも無い色を背景と誤認することはない (designdiff#376)。
  let shared: { color: [number, number, number]; support: number } | undefined;
  for (const design of designCandidates.slice(0, 5)) {
    for (const screenshot of screenshotCandidates.slice(0, 5)) {
      if (
        design.coverage < MIN_BACKGROUND_COVERAGE ||
        screenshot.coverage < MIN_BACKGROUND_COVERAGE ||
        !backgroundsMatch(design.color, screenshot.color)
      ) {
        continue;
      }
      const support = Math.min(design.coverage, screenshot.coverage);
      if (shared === undefined || support > shared.support) {
        shared = { color: design.color, support };
      }
    }
  }
  return shared?.color;
};

const findSharedForeground = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  background: readonly number[],
  ignoreMask?: Uint8Array,
): [number, number, number] | undefined => {
  let foreground: [number, number, number] | undefined;
  let foregroundDistance = 0;
  for (let y = window.top; y < window.bottom; y++) {
    for (let x = window.left; x < window.right; x++) {
      const pixelIndex = y * width + x;
      if (ignoreMask?.[pixelIndex]) continue;
      const design = colorAt(designPixels, pixelIndex);
      if (maxChannelDelta(design, colorAt(screenshotPixels, pixelIndex)) > CHANNEL_TOLERANCE) {
        continue;
      }
      const distance = Math.sqrt(squaredDistance(design, background));
      if (distance > foregroundDistance) {
        foreground = design;
        foregroundDistance = distance;
      }
    }
  }
  return foregroundDistance >= MIN_FOREGROUND_CONTRAST ? foreground : undefined;
};

const analyzeRasterPixels = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  background: readonly number[],
  foreground: readonly number[],
  ignoreMask?: Uint8Array,
): { sharedCorePixelCount: number; changedPixelCount: number } | undefined => {
  let sharedCorePixelCount = 0;
  let changedPixelCount = 0;
  for (let y = window.top; y < window.bottom; y++) {
    for (let x = window.left; x < window.right; x++) {
      const pixelIndex = y * width + x;
      if (ignoreMask?.[pixelIndex]) continue;
      const design = colorAt(designPixels, pixelIndex);
      const screenshot = colorAt(screenshotPixels, pixelIndex);
      const designBlend = blendAlphaAndResidual(design, background, foreground);
      const screenshotBlend = blendAlphaAndResidual(screenshot, background, foreground);
      if (Math.max(designBlend.residual, screenshotBlend.residual) > MAX_BLEND_RESIDUAL) {
        return undefined;
      }
      const designCore = designBlend.alpha >= CORE_ALPHA;
      const screenshotCore = screenshotBlend.alpha >= CORE_ALPHA;
      if (designCore !== screenshotCore) return undefined;
      if (designCore) sharedCorePixelCount++;
      if (maxChannelDelta(design, screenshot) <= CHANNEL_TOLERANCE) continue;
      const alphas = [designBlend.alpha, screenshotBlend.alpha];
      if (alphas.some((alpha) => alpha <= EDGE_ALPHA_MIN || alpha >= EDGE_ALPHA_MAX)) {
        return undefined;
      }
      if (
        !changeTouchesCore(
          designPixels,
          screenshotPixels,
          width,
          window,
          x,
          y,
          background,
          foreground,
          ignoreMask,
        )
      ) {
        return undefined;
      }
      changedPixelCount++;
    }
  }
  return changedPixelCount > 0 && sharedCorePixelCount > 0
    ? { sharedCorePixelCount, changedPixelCount }
    : undefined;
};

const changeTouchesCore = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  x: number,
  y: number,
  background: readonly number[],
  foreground: readonly number[],
  ignoreMask?: Uint8Array,
): boolean => {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const neighborX = x + dx;
      const neighborY = y + dy;
      if (
        neighborX < window.left ||
        neighborX >= window.right ||
        neighborY < window.top ||
        neighborY >= window.bottom
      ) {
        continue;
      }
      const neighborIndex = neighborY * width + neighborX;
      if (ignoreMask?.[neighborIndex]) continue;
      const design = blendAlphaAndResidual(
        colorAt(designPixels, neighborIndex),
        background,
        foreground,
      );
      const screenshot = blendAlphaAndResidual(
        colorAt(screenshotPixels, neighborIndex),
        background,
        foreground,
      );
      if (design.alpha >= CORE_ALPHA && screenshot.alpha >= CORE_ALPHA) return true;
    }
  }
  return false;
};

export const classifyGlyphEdgeRasterization = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  ignoreMask?: Uint8Array,
): GlyphEdgeRasterEvidence | undefined => {
  const window = resolveRasterWindow(width, height, bbox);
  if (!window) return undefined;
  const background = resolveMatchingBackground(
    designPixels,
    screenshotPixels,
    width,
    window,
    ignoreMask,
  );
  if (!background) return undefined;
  const foreground = findSharedForeground(
    designPixels,
    screenshotPixels,
    width,
    window,
    background,
    ignoreMask,
  );
  if (!foreground) return undefined;
  const analysis = analyzeRasterPixels(
    designPixels,
    screenshotPixels,
    width,
    window,
    background,
    foreground,
    ignoreMask,
  );
  if (!analysis) return undefined;

  return {
    classification: "glyph-edge-rasterization",
    changedPixelCount: analysis.changedPixelCount,
    sharedCorePixelCount: analysis.sharedCorePixelCount,
    backgroundHex: toHex(background),
    foregroundHex: toHex(foreground),
  };
};

export interface SameTokenRasterEvidence {
  classification: "same-token-rasterization";
  changedPixelCount: number;
  backgroundHex: string;
  // 片側だけ色管理・半透明合成で背景がずれる証明では、screenshot 側の
  // 正規化背景を併記する。共通背景の証明では省略する。
  screenshotBackgroundHex?: string;
  foregroundHex: string;
  inkCoverageDelta: number;
  // 証明に使ったインク量差の上限。トポロジ強一致の窓では緩和閾値になるので
  // 発行する診断の threshold にはこの値を使う。
  inkLimit: number;
  // 証明が成立した cluster 周囲の halo。証明窓の画素は共通軸まで検分済みなので、
  // 残差マスクが cluster 外の同じ画素を未説明として再計上しないよう記録する。
  proofHalo: number;
  // 4拘束はどれも平行移動に不変なので、証明は「同じ内容物が数pxずれた」
  // 配置まで通す。実測の Figma 正本 vs 実機撮影では目視で受け入れ済みの
  // 画面でも 3-4px の局所ずれが普通に出るため、ずれ量で証明を落とすと
  // 受け入れ済み画面が FAIL に戻る。証明は維持し、ずれ量を証拠として残す。
  contentOffset?: ContentOffset;
  // 細ストローク緩和段の証明である印。1px 未満のストロークは最深画素が
  // 真のトークン色まで届かず被覆の質量比も数倍に割れるため、厳格段の
  // fg差分・インク量差では同一ストロークを弾いてしまう (designdiff#243)。
  // 緩和段は「同一 bg→fg 軸上の被覆差」を足跡 (alpha>=0.10 の画素範囲) と
  // 新規強インク率で検分する。数値は診断のために残す。
  thinStroke?: {
    // 両側の足跡面積比 (大/小)。太さ変更はストローク周縁へ高 alpha の
    // 環を足すので面積比が 2 倍を大きく越える。
    footprintRatio: number;
    // 片側にだけ現れた強インク (alpha>=0.6) の、足跡に対する割合の大きい方。
    // 被覆差は既存足跡内の濃度差なので低く、太さ変更は周縁の環で高くなる。
    newStrongRatio: number;
    // 新規強インクが両方向へ出る割合 (小さい側/大きい側)。ラスタライザの
    // サブピクセル差は縁の両側で強弱が入れ替わるため高く、一方向の拡幅は低い。
    edgeExchangeBalance: number;
    // 細い側の中心線画素のうち、太い側の足跡内にある割合。
    skeletonInsideContainment: number;
    // 細い側の中心線画素のうち、太い側の足跡から 1px 以内にある割合。
    skeletonNearContainment: number;
    // 細い側の中心線画素のうち、太い側の中心線から 1px 以内にある割合。
    skeletonOverlap: number;
    // 判定に使えた細い側の中心線画素数。極端に少ない窓を形状証明へ使わない。
    skeletonPixelCount: number;
    // 証明が成立した撮影側サンプルオフセット。0 なら同一位置の被覆差のみ。
    shotOffsetDx: number;
    shotOffsetDy: number;
  };
  // 複数色族の一致で証明した経路の診断。単一 bg→fg 軸へ乗らない
  // アイコン+チェックや色付き見出し+本文の混在では、色族ごとの
  // 形状・被覆だけを見る。数値は後から閾値の根拠を辿れるよう残す。
  multiToken?: {
    familyCount: number;
    minimumNearContainment: number;
    minimumCoverageRatio: number;
    // 形状一致を検分した支配色族。証明窓全体ではなくこの色族だけが
    // 検分済みなので、隣接クラスタへ証明を広げるかの判定に使う。
    families: {
      designHex: string;
      screenshotHex: string;
      dx: number;
      dy: number;
    }[];
  };
  // 全幅区切り線の行プロファイル証明。窓内の全差分を軸検分する
  // strict/thin-stroke と違い、証明範囲を隣接クラスタへ伝播できない。
  horizontalRule?: true;
  // 孤立したインク連結成分どうしの形状一致。窓内の全差分を検分する
  // 証明ではないので、証明範囲は隣接クラスタへ伝播しない。
  shapeComponent?: {
    dx: number;
    dy: number;
    nearContainment: number;
    overlap: number;
    massRatio: number;
    recolored: boolean;
  };
}

export interface ContentOffset {
  // screenshot 側の内容物が design 側から (dx, dy) だけ動いている。
  dx: number;
  dy: number;
  // 最良オフセットでのインク分布の正規化相互相関 (-1..1)。丸めない生値。
  // 報告側の確度閾値 (0.8) はこの値で判定するため、丸めは提示側だけで行う。
  peak: number;
  // argmax が探索端に張り付いた軸ごとに true。その軸の真のずれは報告値以上の可能性がある。
  clippedX?: boolean;
  clippedY?: boolean;
  // argmax とほぼ同強度の別極大があるとき true。周期コンテンツのエイリアスで
  // どのピークが真の移動か決まらず、値を主張しない。
  ambiguous?: boolean;
  // 周期走査を実行できなかった理由。周期が強い窓では argmax がエイリアスで
  // ある可能性を排除できていないため、ambiguous と併せて付け、確定値として
  // 扱わせない。type.ts / schema.ts の sameTokenRasterization.contentOffset
  // と同じ選択肢を保つこと。
  periodicityUnchecked?: "fft-window-too-large" | "fft-masked-window";
}

// 前景トークンは両画像で同一色名である必要があるが、ラスタライザ差で数値は僅かに揺れる。
export const FOREGROUND_TOKEN_TOLERANCE = 24;
// 1px でも色相ズレが混ざったら別トークンとみなし、このクラスでは説明しない。
export const RASTER_BLEND_RESIDUAL = 16;
// 同じ太さの文字列が別ラスタライザで描かれたときのインク量差はせいぜい±15%。
// 太さ違い (Regular↔Bold で約30%)・文字欠落はこれを越えるので 0.25 で切る。
const MAX_INK_COVERAGE_DELTA = 0.25;
// トポロジが強一致する窓に限りインク量差を 0.35 まで許す。縁の位置が同一なのに
// インク量だけが増えるのは、フォント版違いや合成太字処理で同じグリフが
// 太く描かれたラスタライザ差 (例: Figma 側 SemiBold と同梱 Inter-SemiBold.ttf の
// stem 差で約30%)。太さ違いの実害は stem の中心がずれてトポロジ側で弾く。
const TIGHT_TOPOLOGY_SHAPE = 0.12;
const RELAXED_INK_COVERAGE_DELTA = 0.35;
// 位置ズレのみの同一トポロジなら Hausdorff 正規化値は 0.1 前後。
// グリフ欠落・要素欠落は領域対角の 1/3 級の空隙を作るので 0.25 で切る。
const MAX_TOPOLOGY_SHAPE = 0.25;
// 証明枠は差分の周辺文脈を見るための窓で、細い stem が縁を占める小窓では
// 背景支配率・インク量差・前景極値が実体より悪く出て証明が崩れる。
// 窓の大きさ自体は証明の意味論に関与しないので、失敗時は段階的に広げて
// 再証明する (designdiff#232)。先に小さい窓を試すため既存の証明済み領域の
// 判定は変わらない。
// halo は段階的に広げる。小さい窓ほどグリフがリングに食い込み背景
//      推定が失敗しやすい。差分片だけが残った 1-2px 幅の cluster では
//      12px でも左右の別片が入らず、中心線の対応を検分できないことがある。
//      24px まで広げる代わりに、広い窓では共通背景・同一軸・トポロジの
//      既存条件を全部通った証明だけを採用する。
const SAME_TOKEN_HALO_CANDIDATES = [HALO_PX, 4, 6, 8, 12, 16, 24] as const;

// 前景トークンの推定は最深3画素の平均。1px未満の細いストロークはAAで
//      最深画素すら真のトークン色に届かず、単一極値だとレンダラ差が
//      そのままトークン差に誤判定される (fig 133 vs app 156 で 24 を越える)。
//      3点平均は真のトークン差 (34ch 級) と描画上の被覆差を分離する。
const FOREGROUND_EXTREME_TOPK = 3;

export const foregroundExtreme = (
  pixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  background: readonly number[],
  ignoreMask?: Uint8Array,
  pixelOffset?: PixelOffset,
  minimumContrast = MIN_FOREGROUND_CONTRAST,
): number[] | undefined => {
  const top: { score: number; color: number[] }[] = [];
  for (let y = window.top; y < window.bottom; y++) {
    for (let x = window.left; x < window.right; x++) {
      const index = y * width + x;
      if (ignoreMask?.[index]) continue;
      const sourceIndex = shiftedIndex(pixels, width, x, y, pixelOffset);
      if (sourceIndex < 0 || ignoreMask?.[sourceIndex]) continue;
      const color = colorAt(pixels, sourceIndex);
      const contrast = maxChannelDelta(background, color);
      if (top.length < FOREGROUND_EXTREME_TOPK || contrast > top[top.length - 1].score) {
        top.push({ score: contrast, color: [...color] });
        top.sort((a, b) => b.score - a.score);
        if (top.length > FOREGROUND_EXTREME_TOPK) top.length = FOREGROUND_EXTREME_TOPK;
      }
    }
  }
  const deepest = top[0];
  if (!deepest || deepest.score < minimumContrast) return undefined;
  return [
    Math.round(top.reduce((s, e) => s + e.color[0], 0) / top.length),
    Math.round(top.reduce((s, e) => s + e.color[1], 0) / top.length),
    Math.round(top.reduce((s, e) => s + e.color[2], 0) / top.length),
  ];
};

export const isOnAxisBlend = (
  pixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  background: readonly number[],
  foreground: readonly number[],
  ignoreMask?: Uint8Array,
  pixelOffset?: PixelOffset,
): boolean => {
  for (let y = window.top; y < window.bottom; y++) {
    for (let x = window.left; x < window.right; x++) {
      const index = y * width + x;
      if (ignoreMask?.[index]) continue;
      const sourceIndex = shiftedIndex(pixels, width, x, y, pixelOffset);
      if (sourceIndex < 0 || ignoreMask?.[sourceIndex]) continue;
      const { residual } = blendAlphaAndResidual(
        colorAt(pixels, sourceIndex),
        background,
        foreground,
      );
      if (residual > RASTER_BLEND_RESIDUAL) return false;
    }
  }
  return true;
};

// 変化の無い文脈画素は、別トークンでも証明の対象にしない。テキスト片の
// 証明窓を広げるとアイコンや装飾が必ず混ざり、静止しているだけで
// 単一 bg→fg 軸の検分を壊す。変化した画素だけを軸へ課すことで、
// 静止した文脈とトークン置換を分ける。
// 「変わっていない」の判定は画素値ノイズ 1ch までに留める。ここを広げると、
// 黒→暗赤のような小さいが知覚できる前景置換まで静止文脈扱いになり、
// bg→fg 軸の検分を免れてしまう。
const UNCHANGED_RGB_DISTANCE_SQ = 3;

const rgbDistanceSq = (a: readonly number[], b: readonly number[]): number => {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return dr * dr + dg * dg + db * db;
};

export const isOnAxisBlendWhenChanged = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  designBackground: readonly number[],
  screenshotBackground: readonly number[],
  designForeground: readonly number[],
  screenshotForeground: readonly number[],
  ignoreMask?: Uint8Array,
  shotOffset?: PixelOffset,
): boolean => {
  for (let y = window.top; y < window.bottom; y++) {
    for (let x = window.left; x < window.right; x++) {
      const index = y * width + x;
      if (ignoreMask?.[index]) continue;
      const shotIndex = shiftedIndex(screenshotPixels, width, x, y, shotOffset);
      if (shotIndex < 0 || ignoreMask?.[shotIndex]) continue;
      const designColor = colorAt(designPixels, index);
      const screenshotColor = colorAt(screenshotPixels, shotIndex);
      if (rgbDistanceSq(designColor, screenshotColor) <= UNCHANGED_RGB_DISTANCE_SQ) {
        continue;
      }
      if (
        blendAlphaAndResidual(designColor, designBackground, designForeground).residual >
          RASTER_BLEND_RESIDUAL ||
        blendAlphaAndResidual(screenshotColor, screenshotBackground, screenshotForeground)
          .residual > RASTER_BLEND_RESIDUAL
      ) {
        return false;
      }
    }
  }
  return true;
};

export const inkCoverage = (
  pixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  background: readonly number[],
  foreground: readonly number[],
  ignoreMask?: Uint8Array,
  pixelOffset?: PixelOffset,
): number => {
  let coverage = 0;
  for (let y = window.top; y < window.bottom; y++) {
    for (let x = window.left; x < window.right; x++) {
      const index = y * width + x;
      if (ignoreMask?.[index]) continue;
      const sourceIndex = shiftedIndex(pixels, width, x, y, pixelOffset);
      if (sourceIndex < 0 || ignoreMask?.[sourceIndex]) continue;
      coverage += blendAlphaAndResidual(colorAt(pixels, sourceIndex), background, foreground).alpha;
    }
  }
  return coverage;
};

// ずれ量の探索幅。真のずれがこれを越えても、領域対角で正規化するシフト許容
// ハウスドルフでは証明が通りうる。その場合 argmax は探索端に張り付くので、
// 推定値は下限として clipped 印を付けて返す。
export const CONTENT_OFFSET_SEARCH_PX = 4;

// argmax のローブ外にそこそこ強い「別極大」があると、周期コンテンツの
// エイリアスでどれが真の移動か窓内では判別できない。探索端へ向かう
// 立ち上がり斜面は同じピークの側面なので、近傍内の局所最大だけを数える。
const OFFSET_ALIAS_RATIO = 0.5;
// 別極大が見つからなくても窓内コンテンツ自体が強周期を持つならずれ量は
// 周期の剰余でしか決まらない。エイリアス対が両方探索幅の外に逃げると
// 別極大が存在しないため、design 同士の自己相関でも周期を検出する。
// エイリアス強度は自己相関に比例するので、検出閾値は issue 発火側の
// 相関閾値 (0.8) より下に置かないと発火しうる周期抜けが残る。
const OFFSET_PERIODIC_MIN = 0.75;
// 周期走査の総コスト上目安 (lag 数 × 窓画素数)。払える窓では全 lag を
// 密走査し、これを越える大窓では線走査に切り替える。
const OFFSET_PERIODIC_DENSE_OPS = 50_000_000;
// 相関候補の「インクを含む組」の下限。組数は背景どうしの一致で簡単に
// 稼げるが、単点どうしは平行移動すれば必ず完全一致するため、インク 1 画素
// の一致だけで ncc=1 が立つ。空白の多さから確度を推断しない。
const OFFSET_INFORMATIVE_MIN = 8;
// インクとみなす alpha の下限。背景の支配色推定は ±4ch のディザを許すため
// 最小コントラスト (64) の軸では alpha 約 0.06 まで出る。それより上に置き、
// 背景の揺らぎをインクに数えない。
const OFFSET_INFORMATIVE_ALPHA = 0.1;

const isLocalMaxInGrid = (scores: Float64Array, dx: number, dy: number): boolean => {
  const span = CONTENT_OFFSET_SEARCH_PX * 2 + 1;
  const score = scores[(dy + CONTENT_OFFSET_SEARCH_PX) * span + dx + CONTENT_OFFSET_SEARCH_PX];
  if (Number.isNaN(score)) return false;
  for (let ny = dy - 1; ny <= dy + 1; ny++) {
    for (let nx = dx - 1; nx <= dx + 1; nx++) {
      if (nx === dx && ny === dy) continue;
      if (
        nx < -CONTENT_OFFSET_SEARCH_PX ||
        nx > CONTENT_OFFSET_SEARCH_PX ||
        ny < -CONTENT_OFFSET_SEARCH_PX ||
        ny > CONTENT_OFFSET_SEARCH_PX
      )
        continue;
      const neighbor =
        scores[(ny + CONTENT_OFFSET_SEARCH_PX) * span + nx + CONTENT_OFFSET_SEARCH_PX];
      if (!Number.isNaN(neighbor) && neighbor > score) return false;
    }
  }
  return true;
};

const secondPeakScore = (scores: Float64Array, bestDx: number, bestDy: number): number => {
  const span = CONTENT_OFFSET_SEARCH_PX * 2 + 1;
  let secondBest = Number.NEGATIVE_INFINITY;
  for (let dy = -CONTENT_OFFSET_SEARCH_PX; dy <= CONTENT_OFFSET_SEARCH_PX; dy++) {
    for (let dx = -CONTENT_OFFSET_SEARCH_PX; dx <= CONTENT_OFFSET_SEARCH_PX; dx++) {
      if (Math.max(Math.abs(dx - bestDx), Math.abs(dy - bestDy)) < 2) continue;
      const score = scores[(dy + CONTENT_OFFSET_SEARCH_PX) * span + dx + CONTENT_OFFSET_SEARCH_PX];
      if (!Number.isNaN(score) && isLocalMaxInGrid(scores, dx, dy) && score > secondBest)
        secondBest = score;
    }
  }
  return secondBest;
};

// ベタ面の高原状自己相関を弾くため厳密な局所最大だけを周期とみなす。
const isStrictSelfMax = (
  selfAt: (dx: number, dy: number) => number,
  dx: number,
  dy: number,
): boolean => {
  const score = selfAt(dx, dy);
  if (Number.isNaN(score) || score < OFFSET_PERIODIC_MIN) return false;
  for (let ny = dy - 1; ny <= dy + 1; ny++) {
    for (let nx = dx - 1; nx <= dx + 1; nx++) {
      if (nx === dx && ny === dy) continue;
      const neighbor = nx === 0 && ny === 0 ? 1 : selfAt(nx, ny);
      if (!Number.isNaN(neighbor) && neighbor >= score) return false;
    }
  }
  return true;
};

const scanAllSelfLags = (
  selfAt: (dx: number, dy: number) => number,
  spanX: number,
  spanY: number,
): boolean => {
  for (let dy = -spanY; dy <= spanY; dy++) {
    for (let dx = -spanX; dx <= spanX; dx++) {
      if (dx === 0 && dy === 0) continue;
      if (isStrictSelfMax(selfAt, dx, dy)) return true;
    }
  }
  return false;
};

// 周期走査の結果。周期なし (periodic=false, unchecked 無し) は「走査して
// 周期が無かった」の主張であり、「走査できなかった」とは区別する。走査不能を
// 周期なしと偽ると、周期コンテンツのエイリアスを確定オフセットとして主張する。
interface PeriodicityScan {
  periodic: boolean;
  unchecked?: ContentOffset["periodicityUnchecked"];
}

const scanPeriodicity = (
  selfCorrelate: (dx: number, dy: number) => number,
  design: Float64Array,
  width: number,
  height: number,
  masked: boolean,
): PeriodicityScan => {
  // 周期は窓内に 2 周期以上収まる範囲でしか検証できない。全 lag を走査する:
  // 直接計算が払える窓では逐次 (マスク画素は組から除外する)、払えない大窓では
  // FFT で全 lag 面を一括して求める。FFT は窓を 0 詰めした信号の正規化項まで
  // 計算に含めるため、ignoreMask 付きの窓では値が直接計算と一致しない
  // (実測: 周期7の縦帯で lag7 の自己相関 1.0 が 0.91 に落ちる)。検出閾値
  // (0.75) を跨ぐ乖離なので、周期なしとは断定せず走査不能として返す。
  const spanX = width >> 1;
  const spanY = height >> 1;
  const padX = spanX + 1;
  const padY = spanY + 1;
  const stride = padX * 2 + 1;
  if ((spanX * 2 + 1) * (spanY * 2 + 1) * width * height <= OFFSET_PERIODIC_DENSE_OPS) {
    const selfScores = new Map<number, number>();
    const selfAt = (dx: number, dy: number): number => {
      const key = (dy + padY) * stride + dx + padX;
      let cached = selfScores.get(key);
      if (cached === undefined) {
        cached = selfCorrelate(dx, dy);
        selfScores.set(key, cached);
      }
      return cached;
    };
    return { periodic: scanAllSelfLags(selfAt, spanX, spanY) };
  }
  if (masked) return { periodic: false, unchecked: "fft-masked-window" };
  const plane = selfNccPlane(design, width, height, spanX, spanY);
  // セル上限を越える窓では全 lag 面を作れない。周期なしと断定すると
  // 周期コンテンツのエイリアスを確定オフセットとして主張するので、
  // 走査不能を理由付きで上位に伝える。
  if (plane === undefined) return { periodic: false, unchecked: "fft-window-too-large" };
  const selfAt = (dx: number, dy: number): number => plane[(dy + padY) * stride + dx + padX];
  return { periodic: scanAllSelfLags(selfAt, spanX, spanY) };
};

// 曖昧判定の結果。周期走査不能は「値を主張できない」だけでなく、人間が
// 再測定の指針を持てるように理由も残す。
interface OffsetDisambiguation {
  ambiguous: boolean;
  unchecked?: ContentOffset["periodicityUnchecked"];
}

const detectAmbiguousOffset = (
  scores: Float64Array,
  best: number,
  bestDx: number,
  bestDy: number,
  selfCorrelate: (dx: number, dy: number) => number,
  design: Float64Array,
  width: number,
  height: number,
  masked: boolean,
): OffsetDisambiguation => {
  if (secondPeakScore(scores, bestDx, bestDy) >= best * OFFSET_ALIAS_RATIO) {
    return { ambiguous: true };
  }
  // 移動ゼロで説明できる窓は周期走査をしない。周期の落とし穴は「argmax が
  // 周期の剰余の偽の移動を主張する」ことで、主張がゼロなら検証不要。
  if (bestDx === 0 && bestDy === 0) return { ambiguous: false };
  const scan = scanPeriodicity(selfCorrelate, design, width, height, masked);
  if (scan.periodic) return { ambiguous: true };
  return scan.unchecked === undefined
    ? { ambiguous: false }
    : { ambiguous: true, unchecked: scan.unchecked };
};

// 窓内のインク分布 (bg→fg 軸上の alpha) を正規化相互相関で突き合わせ、
// screenshot 側の内容物がどれだけ平行移動しているかを推定する。AA の被覆差は
// 相関ピークの位置を動かさず、内容物の移動だけがピークを中心から離す。
// 窓全体の相関なので、動かなかった塊が大きい窓ではずれを過小推定する。
export const estimateContentOffset = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  background: readonly number[],
  designForeground: readonly number[],
  screenshotForeground: readonly number[],
  ignoreMask?: Uint8Array,
  screenshotBackground: readonly number[] = background,
): ContentOffset | undefined => {
  const w = window.right - window.left;
  const h = window.bottom - window.top;
  const design = new Float64Array(w * h);
  const shot = new Float64Array(w * h);
  const valid = new Uint8Array(w * h);
  let masked = false;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const index = (window.top + y) * width + window.left + x;
      if (ignoreMask?.[index]) {
        masked = true;
        continue;
      }
      const i = y * w + x;
      valid[i] = 1;
      design[i] = blendAlphaAndResidual(
        colorAt(designPixels, index),
        background,
        designForeground,
      ).alpha;
      shot[i] = blendAlphaAndResidual(
        colorAt(screenshotPixels, index),
        screenshotBackground,
        screenshotForeground,
      ).alpha;
    }
  }

  const span = CONTENT_OFFSET_SEARCH_PX * 2 + 1;
  const scores = new Float64Array(span * span).fill(Number.NaN);
  const correlate = (dx: number, dy: number, shifted: Float64Array = shot): number => {
    let count = 0;
    let informative = 0;
    let sumD = 0;
    let sumS = 0;
    let sumDD = 0;
    let sumSS = 0;
    let sumDS = 0;
    for (let y = Math.max(0, -dy); y < Math.min(h, h - dy); y++) {
      for (let x = Math.max(0, -dx); x < Math.min(w, w - dx); x++) {
        const i = y * w + x;
        const j = (y + dy) * w + x + dx;
        if (!valid[i] || !valid[j]) continue;
        const d = design[i];
        const s = shifted[j];
        count++;
        if (d > OFFSET_INFORMATIVE_ALPHA || s > OFFSET_INFORMATIVE_ALPHA) informative++;
        sumD += d;
        sumS += s;
        sumDD += d * d;
        sumSS += s * s;
        sumDS += d * s;
      }
    }
    // 組数は背景どうしの一致で簡単に稼げる。相関の有意さはインクを含む組で
    // 判定しないと、孤立点 1 つの一致が ncc=1 の確定ずれとして報告される。
    if (count < 4 || informative < OFFSET_INFORMATIVE_MIN) return Number.NaN;
    const varD = sumDD - (sumD * sumD) / count;
    const varS = sumSS - (sumS * sumS) / count;
    if (varD <= 1e-9 || varS <= 1e-9) return Number.NaN;
    return (sumDS - (sumD * sumS) / count) / Math.sqrt(varD * varS);
  };

  let best = Number.NEGATIVE_INFINITY;
  let bestDx = 0;
  let bestDy = 0;
  for (let dy = -CONTENT_OFFSET_SEARCH_PX; dy <= CONTENT_OFFSET_SEARCH_PX; dy++) {
    for (let dx = -CONTENT_OFFSET_SEARCH_PX; dx <= CONTENT_OFFSET_SEARCH_PX; dx++) {
      const score = correlate(dx, dy);
      scores[(dy + CONTENT_OFFSET_SEARCH_PX) * span + dx + CONTENT_OFFSET_SEARCH_PX] = score;
      if (Number.isNaN(score)) continue;
      // 同点なら小さい移動を採る。移動ゼロで説明できるものを動いたとは言わない。
      const closer = dx * dx + dy * dy < bestDx * bestDx + bestDy * bestDy;
      if (score > best + 1e-12 || (Math.abs(score - best) <= 1e-12 && closer)) {
        best = score;
        bestDx = dx;
        bestDy = dy;
      }
    }
  }
  if (!Number.isFinite(best)) return undefined;

  const disambiguation =
    best > 0
      ? detectAmbiguousOffset(
          scores,
          best,
          bestDx,
          bestDy,
          (dx, dy) => correlate(dx, dy, design),
          design,
          w,
          h,
          masked,
        )
      : { ambiguous: false };

  const scoreAt = (dx: number, dy: number): number =>
    Math.abs(dx) > CONTENT_OFFSET_SEARCH_PX || Math.abs(dy) > CONTENT_OFFSET_SEARCH_PX
      ? Number.NaN
      : scores[(dy + CONTENT_OFFSET_SEARCH_PX) * span + dx + CONTENT_OFFSET_SEARCH_PX];
  // 整数ピークの両隣で放物線を当ててサブピクセルに詰める。両隣が測れない
  // (探索端・評価不能) ときは整数値のまま返す。
  const refine = (center: number, left: number, right: number): number => {
    if (Number.isNaN(left) || Number.isNaN(right)) return center;
    const curvature = left - 2 * best + right;
    if (curvature >= -1e-9) return center;
    return center + Math.max(-0.5, Math.min(0.5, (left - right) / (2 * curvature)));
  };
  const clippedX = Math.abs(bestDx) === CONTENT_OFFSET_SEARCH_PX;
  const clippedY = Math.abs(bestDy) === CONTENT_OFFSET_SEARCH_PX;
  // 証拠は生値で残す。報告側は確度 0.8・ずれ 1.5/3.5px の閾値をこの値で
  // 判定するため、ここで丸めると閾値直下の値が閾値以上に化ける。丸めは
  // 報告文面の整形だけに任せる。相関は数学的に [-1,1] なので、浮動小数点の
  // 桁あふれ (1.0000000000000002) だけスキーマ上限に収める。
  return {
    dx: refine(bestDx, scoreAt(bestDx - 1, bestDy), scoreAt(bestDx + 1, bestDy)),
    dy: refine(bestDy, scoreAt(bestDx, bestDy - 1), scoreAt(bestDx, bestDy + 1)),
    peak: Math.max(-1, Math.min(1, best)),
    ...(clippedX ? { clippedX: true } : {}),
    ...(clippedY ? { clippedY: true } : {}),
    ...(disambiguation.ambiguous ? { ambiguous: true } : {}),
    ...(disambiguation.unchecked ? { periodicityUnchecked: disambiguation.unchecked } : {}),
  };
};

export const countChangedPixels = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  ignoreMask?: Uint8Array,
  shotOffset?: PixelOffset,
): number => {
  let changed = 0;
  for (let y = window.top; y < window.bottom; y++) {
    for (let x = window.left; x < window.right; x++) {
      const index = y * width + x;
      if (ignoreMask?.[index]) continue;
      const sourceIndex = shiftedIndex(screenshotPixels, width, x, y, shotOffset);
      if (sourceIndex < 0 || ignoreMask?.[sourceIndex]) continue;
      const design = colorAt(designPixels, index);
      const screenshot = colorAt(screenshotPixels, sourceIndex);
      if (maxChannelDelta(design, screenshot) > CHANNEL_TOLERANCE) changed++;
    }
  }
  return changed;
};

// ── font-weight 置換の検分 (designdiff#451) ─────────────────────────────
// インク量差だけでは Regular↔Bold (~35%) と同-weight ラスタライザ差 (~30%) が
// 近接し、上限を締めると受け入れ済み画面へ戻る。そこでインク量差を入口にしつつ、
// 低alpha足跡の幅比と高alpha中心線の幅差を併せて見る。被覆が濃くなるだけの
// ラスタライザ差は中心線の幾何幅を動かさないが、weight 置換は stroke 自体を広げる。
// 幅比は Regular→Bold の実測帯だけに絞る。1.6倍を大きく越える窓は文字weight
// というより線幅・別要素・大きなレンダラ差の見方が強く、局所窓では分けられない。
const FONT_WEIGHT_FOOTPRINT_ALPHA = 0.1;
const FONT_WEIGHT_CORE_ALPHA = 0.6;
const FONT_WEIGHT_MIN_INK_COVERAGE_DELTA = 0.3;
const FONT_WEIGHT_MIN_OUTER_WIDTH_RATIO = 1.47;
const FONT_WEIGHT_MAX_OUTER_WIDTH_RATIO = 1.6;
const FONT_WEIGHT_MIN_CORE_RIDGE_WIDTH_DIFF = 0.04;

interface StrokeWeightProfile {
  footprintWidth: number;
  coreRidgeWidth: number;
}

// 2-pass の chamfer 距離でよいのは、両画像へ同じ近似を適用して差だけを見るため。
// 厳密距離との誤差は同方向へ乗り、weight 置換が作る中心線幅差の符号は保たれる。
const chamferDistanceToBackground = (
  mask: Uint8Array,
  width: number,
  height: number,
): Float64Array => {
  const distance = new Float64Array(width * height).fill(Number.POSITIVE_INFINITY);
  for (let i = 0; i < width * height; i++) {
    if (mask[i] === 0) distance[i] = 0;
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      if (mask[index] === 0) continue;
      let value = distance[index];
      if (x > 0) value = Math.min(value, distance[index - 1] + 1);
      if (y > 0) value = Math.min(value, distance[index - width] + 1);
      if (x > 0 && y > 0) value = Math.min(value, distance[index - width - 1] + Math.SQRT2);
      if (x + 1 < width && y > 0) {
        value = Math.min(value, distance[index - width + 1] + Math.SQRT2);
      }
      distance[index] = value;
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      const index = y * width + x;
      if (mask[index] === 0) continue;
      let value = distance[index];
      if (x + 1 < width) value = Math.min(value, distance[index + 1] + 1);
      if (y + 1 < height) value = Math.min(value, distance[index + width] + 1);
      if (x + 1 < width && y + 1 < height) {
        value = Math.min(value, distance[index + width + 1] + Math.SQRT2);
      }
      if (x > 0 && y + 1 < height) {
        value = Math.min(value, distance[index + width - 1] + Math.SQRT2);
      }
      distance[index] = value;
    }
  }
  return distance;
};

// 高原状の中心線では隣接値が等しい。厳密な極大だけを拾うと太い stroke の
// 中心が全部抜けるため、「より大きい隣接が無い」画素を中心線として数える。
const meanRidgeWidth = (mask: Uint8Array, width: number, height: number): number | undefined => {
  const distance = chamferDistanceToBackground(mask, width, height);
  let ridgeDistanceSum = 0;
  let ridgeCount = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      if (mask[index] === 0) continue;
      const value = distance[index];
      let ridge = true;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const neighborIndex = ny * width + nx;
          if (mask[neighborIndex] !== 0 && distance[neighborIndex] > value) ridge = false;
        }
      }
      if (ridge) {
        ridgeDistanceSum += value;
        ridgeCount++;
      }
    }
  }
  return ridgeCount > 0 ? ridgeDistanceSum / ridgeCount : undefined;
};

// stroke 幅は alpha そのものではなく、低alpha足跡の質量/周長と高alpha核の
// 中心線幅から推る。alpha を 0..1 に留めるのは、軸外れや背景推定の揺らぎで
// 負・過剰な被覆が幅推定へ逆流するのを止めるため。
const measureStrokeWeightProfile = (
  pixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  background: readonly number[],
  foreground: readonly number[],
  ignoreMask?: Uint8Array,
  pixelOffset?: PixelOffset,
): StrokeWeightProfile | undefined => {
  const windowWidth = window.right - window.left;
  const windowHeight = window.bottom - window.top;
  const footprintMask = new Uint8Array(windowWidth * windowHeight);
  const coreMask = new Uint8Array(windowWidth * windowHeight);
  let inkMass = 0;
  let footprintCount = 0;
  for (let y = 0; y < windowHeight; y++) {
    for (let x = 0; x < windowWidth; x++) {
      const windowX = window.left + x;
      const windowY = window.top + y;
      const pixelIndex = windowY * width + windowX;
      if (ignoreMask?.[pixelIndex]) continue;
      const sourceIndex = shiftedIndex(pixels, width, windowX, windowY, pixelOffset);
      if (sourceIndex < 0 || ignoreMask?.[sourceIndex]) continue;
      const alpha = Math.min(
        1,
        Math.max(
          0,
          blendAlphaAndResidual(colorAt(pixels, sourceIndex), background, foreground).alpha,
        ),
      );
      const localIndex = y * windowWidth + x;
      inkMass += alpha;
      if (alpha >= FONT_WEIGHT_FOOTPRINT_ALPHA) {
        footprintMask[localIndex] = 1;
        footprintCount++;
      }
      if (alpha >= FONT_WEIGHT_CORE_ALPHA) coreMask[localIndex] = 1;
    }
  }
  if (footprintCount < 4) return undefined;
  let perimeter = 0;
  for (let y = 0; y < windowHeight; y++) {
    for (let x = 0; x < windowWidth; x++) {
      const index = y * windowWidth + x;
      if (footprintMask[index] === 0) continue;
      if (
        x === 0 ||
        x === windowWidth - 1 ||
        y === 0 ||
        y === windowHeight - 1 ||
        footprintMask[index - 1] === 0 ||
        footprintMask[index + 1] === 0 ||
        footprintMask[index - windowWidth] === 0 ||
        footprintMask[index + windowWidth] === 0
      ) {
        perimeter++;
      }
    }
  }
  const coreRidgeWidth = meanRidgeWidth(coreMask, windowWidth, windowHeight);
  if (perimeter === 0 || coreRidgeWidth === undefined) return undefined;
  return {
    footprintWidth: (2 * inkMass) / perimeter,
    coreRidgeWidth,
  };
};

interface RasterProofColors {
  background: readonly number[];
  designForeground: readonly number[];
  screenshotForeground: readonly number[];
}

interface StrictSameTokenProof extends RasterProofColors {
  evidence: SameTokenRasterEvidence;
}

// strict / thin-stroke の証明が成立しそうな窓だけへ適用する。証明と独立に
// 全窓で発火させると、テキストでない線幅差まで same-token 判定を止めてしまう。
const detectFontWeightSubstitutionAtHalo = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  halo: number,
  inkDelta: number,
  ignoreMask?: Uint8Array,
  shotOffset?: PixelOffset,
  proven?: RasterProofColors,
): boolean => {
  if (!Number.isFinite(inkDelta) || inkDelta < FONT_WEIGHT_MIN_INK_COVERAGE_DELTA) return false;
  const window = resolveRasterWindow(width, height, bbox, halo);
  if (!window) return false;
  const background =
    proven?.background ??
    resolveMatchingBackground(
      designPixels,
      screenshotPixels,
      width,
      window,
      ignoreMask,
      shotOffset,
    );
  if (!background) return false;
  const designForeground =
    proven?.designForeground ??
    foregroundExtreme(designPixels, width, window, background, ignoreMask);
  const screenshotForeground =
    proven?.screenshotForeground ??
    foregroundExtreme(screenshotPixels, width, window, background, ignoreMask, shotOffset);
  if (!designForeground || !screenshotForeground) return false;
  const designProfile = measureStrokeWeightProfile(
    designPixels,
    width,
    window,
    background,
    designForeground,
    ignoreMask,
  );
  const screenshotProfile = measureStrokeWeightProfile(
    screenshotPixels,
    width,
    window,
    background,
    screenshotForeground,
    ignoreMask,
    shotOffset,
  );
  if (!designProfile || !screenshotProfile) return false;
  const outerWidthRatio =
    Math.max(designProfile.footprintWidth, screenshotProfile.footprintWidth) /
    Math.max(1e-9, Math.min(designProfile.footprintWidth, screenshotProfile.footprintWidth));
  const coreRidgeWidthDiff = Math.abs(
    designProfile.coreRidgeWidth - screenshotProfile.coreRidgeWidth,
  );
  return (
    outerWidthRatio >= FONT_WEIGHT_MIN_OUTER_WIDTH_RATIO &&
    outerWidthRatio <= FONT_WEIGHT_MAX_OUTER_WIDTH_RATIO &&
    coreRidgeWidthDiff >= FONT_WEIGHT_MIN_CORE_RIDGE_WIDTH_DIFF
  );
};

/**
 * 同一トークン・同一トポロジのラスタライザ差分だけを証明する狭い分類。
 *
 * 4つの独立した拘束を全部満たす領域だけが対象:
 * 1. 両画像の全画素が共通 bg→fg 軸上のブレンドである (色相ズレ = 別トークン → 拒否)
 * 2. 各画像の最前景トークンが一致 (bg/fg の色名が同じ)
 * 3. インク被覆率差が小さい (同じ分量の墨が置かれている)
 * 4. エッジトポロジが近い (欠落したグリフや要素は大きな空隙を作り弾かれる)
 *
 * glyph-edge-rasterization が「同一位置の共有コア」を要求するのに対し、
 * こちらは位置を共有しない同一トークンを許容する。欠落・色違い・太さ違いの
 * 実害は各拘束が弾くため、このクラスに入れば要素レベルでは一致とみなせる。
 */
const classifySameTokenRasterizationAtHalo = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  halo: number,
  effectiveShape: number,
  ignoreMask?: Uint8Array,
): StrictSameTokenProof | undefined => {
  const window = resolveRasterWindow(width, height, bbox, halo);
  if (!window) return undefined;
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
  if (maxChannelDelta(designForeground, screenshotForeground) > FOREGROUND_TOKEN_TOLERANCE) {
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
  // 両側のインク量が0なら 0/0 で NaN になる。差が無いものとして0扱いにする。
  const inkDelta = Math.abs(designInk - screenshotInk) / Math.max(designInk, screenshotInk, 1e-9);
  const inkLimit =
    effectiveShape <= TIGHT_TOPOLOGY_SHAPE ? RELAXED_INK_COVERAGE_DELTA : MAX_INK_COVERAGE_DELTA;
  // NaN は比較が常に false になり上限判定を素通りし、スキーマ検証で比較全体を落とす。
  if (!Number.isFinite(inkDelta) || inkDelta > inkLimit) return undefined;

  const changedPixelCount = countChangedPixels(
    designPixels,
    screenshotPixels,
    width,
    window,
    ignoreMask,
  );
  if (changedPixelCount === 0) return undefined;

  const contentOffset = estimateContentOffset(
    designPixels,
    screenshotPixels,
    width,
    window,
    background,
    designForeground,
    screenshotForeground,
    ignoreMask,
  );

  return {
    evidence: {
      classification: "same-token-rasterization",
      changedPixelCount,
      backgroundHex: toHex(background),
      foregroundHex: toHex(designForeground),
      inkCoverageDelta: inkDelta,
      inkLimit,
      proofHalo: halo,
      ...(contentOffset ? { contentOffset } : {}),
    },
    background,
    designForeground,
    screenshotForeground,
  };
};

// 細ストローク段では、窓の支配背景を片側ごとに正規化できる。入力欄の
// 半透明合成や色管理では、同じ面でも design 側は白・screenshot 側は淡色へ
// 数chずれる。 strict 段の共通背景証明とは別経路にし、背景そのものの広い
// ずれは残差計測へ残す。
const resolveIndependentBackgrounds = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  ignoreMask?: Uint8Array,
  shotOffset?: PixelOffset,
): { design: [number, number, number]; screenshot: [number, number, number] } | undefined => {
  const args = [width, window.left, window.top, window.right, window.bottom] as const;
  const design = dominantColor(designPixels, ...args, false, ignoreMask);
  const screenshot = dominantColor(screenshotPixels, ...args, false, ignoreMask, shotOffset);
  if (
    design === undefined ||
    screenshot === undefined ||
    design.coverage < MIN_BACKGROUND_COVERAGE ||
    screenshot.coverage < MIN_BACKGROUND_COVERAGE ||
    !backgroundsMatch(design.color, screenshot.color)
  ) {
    return undefined;
  }
  return { design: design.color, screenshot: screenshot.color };
};

// ── 細ストローク緩和段 (designdiff#243) ──────────────────────────────────
// 厳格段が弾く実測ケースの分解:
//  - 最深3画素の fg 差が 24 を超える: 1px 未満ストロークの AA は最深画素まで
//    トークン色に届かず、同一ストロークでも極値が 25-80ch ずれる。
//  - インク質量比が 0.35 を超える: 1-2px のストロークでは被覆差 1px が質量比で
//    数倍に現れ、同一ストロークでも inkDelta が 0.9 まで出る。
//  - ±3px トポロジが 0.25 を超える: 別フォントの細グリフは輪郭自体がずれる。
// その代わりの拘束: 変化した画素が片側ごとの bg→fg 軸から外れないこと、
// 足跡 (alpha>=0.10 の画素数) の比が 2.2 倍以下であること、片側の強インク
// (alpha>=0.6) が他側の無インク位置 (alpha<0.15) に現れる率が 38% 以下である
// こと。入力欄の半透明合成では背景が片側だけ数chずれるため、背景だけは
// 片側ごとに正規化する。太さ変更 (linewidth) は周縁へ高 alpha の環を足すため
// 足跡比>=2.6 または新規強インク率>=0.4 となり、ここで弾ける。
// サンプル位置のオフセットは ±1px まで: 被覆差に加えてコンテンツ全体が
// 1px ずれた実測を許容する。2px 以上のずれはこの集合に入らないため、
// 意図した位置ずれは従来どおり FAIL のまま残る。
const THIN_STROKE_OFFSETS: readonly PixelOffset[] = [
  NO_OFFSET,
  { dx: 1, dy: 0 },
  { dx: -1, dy: 0 },
  { dx: 0, dy: 1 },
  { dx: 0, dy: -1 },
  { dx: 1, dy: 1 },
  { dx: -1, dy: -1 },
  { dx: 1, dy: -1 },
  { dx: -1, dy: 1 },
];
// 足跡の alpha 閾値。縁の極薄い被覆 (alpha<0.1) は背景揺らぎと区別がつかない
// ため、形状の判定には含めない。
const THIN_STROKE_FOOT_ALPHA = 0.1;
// 強インクの alpha 閾値。周縁へ足される linewidth の環は最深色 (alpha ~0.85)
// なので、中間被覆 (0.15-0.5) とは分けて見る。
const THIN_STROKE_STRONG_ALPHA = 0.6;
const THIN_STROKE_EMPTY_ALPHA = 0.15;
// 実測の細ストロークAA差は足跡比 <=2.0・新規強インク率 <=0.35、合成した
// linewidth 差は >=2.6・>=0.40。両側を分ける閾値をこの中間に置く。
const THIN_STROKE_MAX_FOOTPRINT_RATIO = 2.2;
const THIN_STROKE_MAX_NEW_STRONG_RATIO = 0.38;
// 緩和段のトポロジ上限。別フォントの細グリフは shift-tolerant Hausdorff で
// 0.4 前後まで出る。グリフ欠落・要素欠落は 0.5 超の空隙を作るのでここで切る。
const THIN_STROKE_TOPOLOGY_SHAPE = 0.5;
// 緩和段でもインク質量差を診断として残すために inkLimit として出す値。
// 質量比は拘束に使わない (足跡ゲートが代理) が、発行する issue の threshold
// 欄には「緩和段である」ことが分かる値を入れる。
const THIN_STROKE_INK_LIMIT = 1;
// 細ストロークでは最深画素も真のトークン色へ届かず、両側の極値は同じ軸の
// 途中点にしかならない。そのため片側の極値がもう片側の先 (alpha>1) にある時は、
// 暗い側を共通端点と見做して色相だけを検分する (designdiff#376)。
const projectColorOnAxis = (
  color: readonly number[],
  background: readonly number[],
  foreground: readonly number[],
): [number, number, number] => {
  const alpha = blendAlphaAndResidual(color, background, foreground).alpha;
  const projectChannel = (channel: 0 | 1 | 2): number =>
    Math.min(
      255,
      Math.max(0, background[channel] + alpha * (foreground[channel] - background[channel])),
    );
  return [projectChannel(0), projectChannel(1), projectChannel(2)];
};

const axisPerceptualResidual = (
  color: readonly number[],
  background: readonly number[],
  foreground: readonly number[],
): number =>
  deltaE2000(
    srgbToLab(color[0], color[1], color[2]),
    srgbToLab(...projectColorOnAxis(color, background, foreground)),
  );

export const colorsShareRasterAxis = (
  background: readonly number[],
  firstForeground: readonly number[],
  secondForeground: readonly number[],
  axisTolerance = 2,
): boolean => {
  const firstOnSecond = blendAlphaAndResidual(firstForeground, background, secondForeground);
  const secondOnFirst = blendAlphaAndResidual(secondForeground, background, firstForeground);
  const firstResidual = axisPerceptualResidual(firstForeground, background, secondForeground);
  const secondResidual = axisPerceptualResidual(secondForeground, background, firstForeground);
  // 暗い色では RGB 残差 16ch でも ΔE が大きく、黒→暗赤の置換を
  // 同一軸と誤認する。中心線の色だけは知覚差で見る。被覆差で片側の
  // 極値が途中点または延長側になる時は alpha>1 を許すが、背景を挟んだ
  // 明暗反転は alpha が負になるので同じ被覆軸へ入れない。
  return (
    firstResidual <= axisTolerance &&
    secondResidual <= axisTolerance &&
    firstOnSecond.alpha > 0 &&
    secondOnFirst.alpha > 0
  );
};

// サブピクセル被覆差では縁の一方側だけでなく反対側にも強インク差が出る。
// 一方向の線幅・ウェイト変更はこの往復が崩れるため、骨格が重なっていても
// 拡幅をラスタライザ差と混同しない (designdiff#376)。
const THIN_STROKE_MIN_EDGE_EXCHANGE_BALANCE = 0.3;
const THIN_STROKE_MIN_SKELETON_INSIDE = 0.15;
const THIN_STROKE_MIN_SKELETON_NEAR = 0.8;
const THIN_STROKE_MIN_SKELETON_PIXELS = 3;
const THIN_STROKE_MAX_UNSUPPORTED_COMPONENT_RATIO = 0.1;
// ±1px までのラスタライズ差を許す段なので、2px 以上の確かな平行移動は
// 被覆差として吸収しない。曖昧な周期性だけでは動いたと断定しない。
const THIN_STROKE_MAX_PROVEN_CONTENT_OFFSET = 1.5;
const THIN_STROKE_MIN_CONTENT_OFFSET_PEAK = 0.8;
// 1px 未満の芯は Figma 側で真のトークン色へ届かず、最深画素でも
// 背景との差が半分程度まで薄まる。strict 段は濃い芯の色名を見る必要が
// あるが、細ストローク段は形状と往復被覆で検分するので、薄い芯も
// 欠落と区別できるよう半分まで拾う。
const THIN_STROKE_MIN_FOREGROUND_CONTRAST = MIN_FOREGROUND_CONTRAST / 2;
// 無彩色の chroma は 0。片側だけ無彩色なら、薄まった同色ではなく
// グレーと有彩色の置き換わりなので低コントラスト免除へ入れない。
const THIN_STROKE_ACHROMATIC_CHROMA = 8;

const hasReciprocalSkeletonProof = (evidence: SameTokenRasterEvidence): boolean => {
  const thinStroke = evidence.thinStroke;
  return (
    thinStroke !== undefined &&
    thinStroke.skeletonPixelCount >= THIN_STROKE_MIN_SKELETON_PIXELS &&
    thinStroke.edgeExchangeBalance >= THIN_STROKE_MIN_EDGE_EXCHANGE_BALANCE &&
    thinStroke.skeletonInsideContainment >= THIN_STROKE_MIN_SKELETON_INSIDE &&
    thinStroke.skeletonNearContainment >= THIN_STROKE_MIN_SKELETON_NEAR
  );
};

interface ThinStrokeCoverage {
  designInk: number;
  screenshotInk: number;
  designFoot: number;
  screenshotFoot: number;
  newStrongShot: number;
  newStrongDesign: number;
  edgeExchangeBalance: number;
  skeletonInsideContainment: number;
  skeletonNearContainment: number;
  skeletonOverlap: number;
  skeletonPixelCount: number;
  unsupportedComponentRatio: number;
}

interface AlphaPlane {
  mask: Uint8Array;
  valid: Uint8Array;
  alphas: Float64Array;
  mass: number;
  foot: number;
}

// 被覆差検分のための窓内計数。design 側は素直に走査し、screenshot 側は
// shotOffset だけずらした位置を読むことで ±1px ドリフトと被覆差が
// 同居する実測を一度の走査で検分する。
const measureAlphaPlane = (
  pixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  background: readonly number[],
  foreground: readonly number[],
  pixelOffset?: PixelOffset,
  ignoreMask?: Uint8Array,
): AlphaPlane => {
  const planeWidth = window.right - window.left;
  const planeHeight = window.bottom - window.top;
  const mask = new Uint8Array(planeWidth * planeHeight);
  const valid = new Uint8Array(planeWidth * planeHeight);
  const alphas = new Float64Array(planeWidth * planeHeight);
  let mass = 0;
  let foot = 0;
  for (let y = window.top; y < window.bottom; y++) {
    for (let x = window.left; x < window.right; x++) {
      const planeIndex = (y - window.top) * planeWidth + (x - window.left);
      const index = y * width + x;
      if (ignoreMask?.[index]) continue;
      const sourceIndex = shiftedIndex(pixels, width, x, y, pixelOffset);
      if (sourceIndex < 0 || ignoreMask?.[sourceIndex]) continue;
      valid[planeIndex] = 1;
      const alpha = Math.min(
        1,
        Math.max(
          0,
          blendAlphaAndResidual(colorAt(pixels, sourceIndex), background, foreground).alpha,
        ),
      );
      alphas[planeIndex] = alpha;
      mass += alpha;
      if (alpha < THIN_STROKE_FOOT_ALPHA) continue;
      foot++;
      mask[planeIndex] = 1;
    }
  }
  return { mask, valid, alphas, mass, foot };
};

// 骨格の包含は「背景までの距離」では測れない。細い側の中心線が太い側の
// インク内へ入るかを見るため、ここではインク画素そのものを起点にした距離を使う。
const chamferDistanceToMask = (mask: Uint8Array, width: number, height: number): Float64Array => {
  const inverse = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) inverse[i] = mask[i] ? 0 : 1;
  return chamferDistanceToBackground(inverse, width, height);
};

// 往復 containment では同じ alpha plane が thin/thick を入れ替えて二度現れる。
// ridge 抽出は mask だけで決まり、各 plane は作った後に変わらないので、
// 方向ごとの再計算を弱参照で省く。
const ridgePixelIndicesCache = new WeakMap<
  Uint8Array,
  { width: number; height: number; indices: number[] }
>();

const ridgePixelIndices = (mask: Uint8Array, width: number, height: number): number[] => {
  const cached = ridgePixelIndicesCache.get(mask);
  if (cached?.width === width && cached.height === height) return cached.indices;
  const distance = chamferDistanceToBackground(mask, width, height);
  const indices: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      if (!mask[index]) continue;
      const value = distance[index];
      let isRidge = true;
      for (let dy = -1; dy <= 1 && isRidge; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const neighborIndex = ny * width + nx;
          if (mask[neighborIndex] && distance[neighborIndex] > value) {
            isRidge = false;
            break;
          }
        }
      }
      if (isRidge) indices.push(index);
    }
  }
  ridgePixelIndicesCache.set(mask, { width, height, indices });
  return indices;
};

const measureSkeletonContainment = (
  thinPlane: AlphaPlane,
  thickPlane: AlphaPlane,
  width: number,
  height: number,
): { inside: number; near: number; overlap: number; count: number } => {
  const ridges = ridgePixelIndices(thinPlane.mask, width, height);
  if (ridges.length === 0) return { inside: 0, near: 0, overlap: 0, count: 0 };
  const distanceToThickInk = chamferDistanceToMask(thickPlane.mask, width, height);
  const thickRidges = ridgePixelIndices(thickPlane.mask, width, height);
  const thickRidgeMask = new Uint8Array(thickPlane.mask.length);
  for (const index of thickRidges) thickRidgeMask[index] = 1;
  let inside = 0;
  let near = 0;
  let overlapping = 0;
  for (const index of ridges) {
    if (thickPlane.mask[index]) inside++;
    // 1px 許容は斜め隣接 (√2) まで含める。直交だけにすると、同じ中心線が
    // 斜めへ 1px ずれただけの細線を形状不一致と誤る。
    if (distanceToThickInk[index] <= 1.5) near++;
    // ridge 同士の overlap も同じ 1.5px だけを見る。この範囲では chamfer の
    // 値は直交1・斜め√2と一致するため、全面の距離場を作らず 3x3 だけで
    // 同じ判定ができる。
    const ridgeY = Math.floor(index / width);
    const ridgeX = index - ridgeY * width;
    let hasNearbyThickRidge = false;
    for (let dy = -1; dy <= 1 && !hasNearbyThickRidge; dy++) {
      const neighborY = ridgeY + dy;
      if (neighborY < 0 || neighborY >= height) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const neighborX = ridgeX + dx;
        if (neighborX < 0 || neighborX >= width) continue;
        if (thickRidgeMask[neighborY * width + neighborX] === 1) {
          hasNearbyThickRidge = true;
          break;
        }
      }
    }
    if (hasNearbyThickRidge) overlapping++;
  }
  return {
    inside: inside / ridges.length,
    near: near / ridges.length,
    overlap: overlapping / ridges.length,
    count: ridges.length,
  };
};

// 集計の足跡比は、近接する細い成分が1本消えても残った成分へ薄まる。
// 骨格の平均も同じ薄まりを受けるため、成分ごとに相手側インクへの支持を見る。
// 同じ stem の被覆差では中心が相手側へ残るが、欠落した stem では成分全体が
// 支持を失う。8画素未満の断片は AA の揺らぎとして扱い、欠落判定に使わない。
const measureUnsupportedInkComponentRatio = (
  sourcePlane: AlphaPlane,
  targetPlane: AlphaPlane,
  width: number,
  height: number,
): number => {
  const distanceToTarget = chamferDistanceToMask(targetPlane.mask, width, height);
  const visited = new Uint8Array(sourcePlane.mask.length);
  const stack: number[] = [];
  let unsupported = 0;
  for (let start = 0; start < sourcePlane.mask.length; start++) {
    if (sourcePlane.mask[start] === 0 || visited[start] === 1) continue;
    const points: number[] = [];
    stack.push(start);
    visited[start] = 1;
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined) break;
      points.push(current);
      const y = Math.floor(current / width);
      const x = current - y * width;
      const neighbors = [
        x > 0 ? current - 1 : -1,
        x < width - 1 ? current + 1 : -1,
        y > 0 ? current - width : -1,
        y < height - 1 ? current + width : -1,
      ];
      for (const next of neighbors) {
        if (next >= 0 && sourcePlane.mask[next] === 1 && visited[next] === 0) {
          visited[next] = 1;
          stack.push(next);
        }
      }
    }
    if (points.length < 8) continue;
    let supported = 0;
    for (const index of points) {
      if (distanceToTarget[index] <= 1.5) supported += 1;
    }
    if (supported / points.length < 0.5) unsupported += points.length;
  }
  return unsupported / Math.max(1, sourcePlane.foot);
};

const measureThinStrokeCoverage = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  designBackground: readonly number[],
  screenshotBackground: readonly number[],
  designForeground: readonly number[],
  screenshotForeground: readonly number[],
  shotOffset: PixelOffset,
  ignoreMask?: Uint8Array,
): ThinStrokeCoverage => {
  const planeWidth = window.right - window.left;
  const planeHeight = window.bottom - window.top;
  const designPlane = measureAlphaPlane(
    designPixels,
    width,
    window,
    designBackground,
    designForeground,
    undefined,
    ignoreMask,
  );
  const screenshotPlane = measureAlphaPlane(
    screenshotPixels,
    width,
    window,
    screenshotBackground,
    screenshotForeground,
    shotOffset,
    ignoreMask,
  );
  let newStrongShot = 0;
  let newStrongDesign = 0;
  // strong/empty の往復計数は plane 化で使った alpha と同じ値を見る。
  // もう一度色分解すると窓全体で3回目の走査になり、coverage ではここが
  // 最も重い証明経路になる。
  for (let planeIndex = 0; planeIndex < designPlane.alphas.length; planeIndex += 1) {
    if (designPlane.valid[planeIndex] === 0 || screenshotPlane.valid[planeIndex] === 0) continue;
    const d = designPlane.alphas[planeIndex] ?? 0;
    const s = screenshotPlane.alphas[planeIndex] ?? 0;
    if (s >= THIN_STROKE_STRONG_ALPHA && d < THIN_STROKE_EMPTY_ALPHA) newStrongShot++;
    if (d >= THIN_STROKE_STRONG_ALPHA && s < THIN_STROKE_EMPTY_ALPHA) newStrongDesign++;
  }
  const newStrongShotRatio = newStrongShot / Math.max(1, screenshotPlane.foot);
  const newStrongDesignRatio = newStrongDesign / Math.max(1, designPlane.foot);
  const largerNewStrongRatio = Math.max(newStrongShotRatio, newStrongDesignRatio);
  const edgeExchangeBalance =
    largerNewStrongRatio === 0
      ? 0
      : Math.min(newStrongShotRatio, newStrongDesignRatio) / largerNewStrongRatio;
  const thinPlane = designPlane.mass <= screenshotPlane.mass ? designPlane : screenshotPlane;
  const thickPlane = designPlane.mass <= screenshotPlane.mass ? screenshotPlane : designPlane;
  const skeleton = measureSkeletonContainment(thinPlane, thickPlane, planeWidth, planeHeight);
  // 片方向だけでは、太い側へだけある stem が検分から抜ける。細い側が
  // 太い側へ完全に入る欠落 (3本→2本) でも thin→thick は 1 になるため、
  // 反対方向も同じ閾値へ掛けて弱い側を証拠にする。
  const reverseSkeleton = measureSkeletonContainment(
    thickPlane,
    thinPlane,
    planeWidth,
    planeHeight,
  );
  const unsupportedComponentRatio = Math.max(
    measureUnsupportedInkComponentRatio(designPlane, screenshotPlane, planeWidth, planeHeight),
    measureUnsupportedInkComponentRatio(screenshotPlane, designPlane, planeWidth, planeHeight),
  );
  return {
    designInk: designPlane.mass,
    screenshotInk: screenshotPlane.mass,
    designFoot: designPlane.foot,
    screenshotFoot: screenshotPlane.foot,
    newStrongShot,
    newStrongDesign,
    edgeExchangeBalance,
    skeletonInsideContainment: Math.min(skeleton.inside, reverseSkeleton.inside),
    skeletonNearContainment: Math.min(skeleton.near, reverseSkeleton.near),
    skeletonOverlap: Math.min(skeleton.overlap, reverseSkeleton.overlap),
    skeletonPixelCount: Math.min(skeleton.count, reverseSkeleton.count),
    unsupportedComponentRatio,
  };
};

// ── 複数色族のラスタライザ差 (designdiff#376) ──────────────────────────
// strict/thin-stroke は全画素を 1 本の bg→fg 軸へ載せるため、緑アイコン+白い
// チェックや色付き見出し+黒本文が同じ窓へ入ると必ず壊れる。一方で実機の
// ラスタライザ差は色族ごとに独立ではなく、同じ形状が被覆と数pxの配置だけ
// 変えて残る。ここでは色族ごとの足跡を分け、主な色族が両側で同じ形へ
// 対応することだけを証明する。色そのものの置換は prototype が対応せず、
// linewidth は被覆比が崩れ、別要素は近接包含が崩れて弾かれる。
const MULTI_TOKEN_MAX_PROTOTYPE_DISTANCE = 40;
const MULTI_TOKEN_PROTOTYPE_MERGE_DISTANCE = 48;
const MULTI_TOKEN_MIN_NEAR_CONTAINMENT = 0.8;
const MULTI_TOKEN_MIN_COVERAGE_RATIO = 0.74;
const MULTI_TOKEN_MIN_FAMILY_PIXELS = 12;
const MULTI_TOKEN_DOMINANT_FAMILY_SHARE = 0.55;
const MULTI_TOKEN_MAX_SHIFT_PX = 6;
const MULTI_TOKEN_BACKGROUND_TOLERANCE = 8;

interface ColorPrototype {
  color: [number, number, number];
  count: number;
}

const rgbDistance = (first: readonly number[], second: readonly number[]): number =>
  Math.hypot(first[0] - second[0], first[1] - second[1], first[2] - second[2]);

const collectColorPrototypes = (
  pixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  background: readonly number[],
  ignoreMask?: Uint8Array,
): ColorPrototype[] => {
  const counts = new Map<number, ColorPrototype>();
  for (let y = window.top; y < window.bottom; y++) {
    for (let x = window.left; x < window.right; x++) {
      const index = y * width + x;
      if (ignoreMask?.[index]) continue;
      const color = colorAt(pixels, index);
      if (maxChannelDelta(color, background) <= MULTI_TOKEN_BACKGROUND_TOLERANCE) continue;
      const key = color[0] * 65536 + color[1] * 256 + color[2];
      const entry = counts.get(key);
      if (entry) entry.count++;
      else counts.set(key, { color: [color[0], color[1], color[2]], count: 1 });
    }
  }
  const sorted = [...counts.values()].sort((a, b) => b.count - a.count);
  const prototypes: ColorPrototype[] = [];
  for (const candidate of sorted) {
    if (candidate.count < 3) continue;
    let duplicate = false;
    for (const existing of prototypes) {
      if (rgbDistance(candidate.color, existing.color) <= MULTI_TOKEN_PROTOTYPE_MERGE_DISTANCE) {
        duplicate = true;
        break;
      }
      const projection = blendAlphaAndResidual(candidate.color, background, existing.color);
      // AA の中間色は別色族ではなく、既に選んだ芯色への bg 混合。
      // これを独立 prototype にすると同じグリフが色族間で分割され、
      // 被覆比が実体より大きく揺れる。
      if (projection.residual <= 10 && projection.alpha >= 0 && projection.alpha <= 1.05) {
        duplicate = true;
        break;
      }
    }
    if (!duplicate) prototypes.push(candidate);
    if (prototypes.length >= 4) break;
  }
  return prototypes;
};

interface MatchedColorPrototype {
  designIndex: number;
  screenshotIndex: number;
  combinedCount: number;
}

const matchColorPrototypes = (
  design: readonly ColorPrototype[],
  screenshot: readonly ColorPrototype[],
): MatchedColorPrototype[] => {
  const matches: MatchedColorPrototype[] = [];
  const used = new Set<number>();
  for (let designIndex = 0; designIndex < design.length; designIndex++) {
    let bestIndex = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let screenshotIndex = 0; screenshotIndex < screenshot.length; screenshotIndex++) {
      if (used.has(screenshotIndex)) continue;
      const distance = rgbDistance(design[designIndex].color, screenshot[screenshotIndex].color);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = screenshotIndex;
      }
    }
    if (bestIndex < 0 || bestDistance > MULTI_TOKEN_MAX_PROTOTYPE_DISTANCE) continue;
    used.add(bestIndex);
    matches.push({
      designIndex,
      screenshotIndex: bestIndex,
      combinedCount: design[designIndex].count + screenshot[bestIndex].count,
    });
  }
  return matches.sort((a, b) => b.combinedCount - a.combinedCount);
};

const buildPrototypeMask = (
  pixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  background: readonly number[],
  prototypes: readonly ColorPrototype[],
  targetIndex: number,
  ignoreMask?: Uint8Array,
): Uint8Array => {
  const windowWidth = window.right - window.left;
  const windowHeight = window.bottom - window.top;
  const mask = new Uint8Array(windowWidth * windowHeight);
  for (let y = window.top; y < window.bottom; y++) {
    for (let x = window.left; x < window.right; x++) {
      const index = y * width + x;
      if (ignoreMask?.[index]) continue;
      const color = colorAt(pixels, index);
      let bestIndex = -1;
      let bestDistance = rgbDistance(color, background);
      for (let prototypeIndex = 0; prototypeIndex < prototypes.length; prototypeIndex++) {
        const distance = rgbDistance(color, prototypes[prototypeIndex].color);
        if (distance < bestDistance) {
          bestDistance = distance;
          bestIndex = prototypeIndex;
        }
      }
      if (bestIndex === targetIndex) {
        mask[(y - window.top) * windowWidth + (x - window.left)] = 1;
      }
    }
  }
  return mask;
};

const maskCentroid = (
  mask: Uint8Array,
  width: number,
  height: number,
): { x: number; y: number; count: number } | undefined => {
  let count = 0;
  let sumX = 0;
  let sumY = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mask[y * width + x]) continue;
      count++;
      sumX += x;
      sumY += y;
    }
  }
  if (count === 0) return undefined;
  return { x: sumX / count, y: sumY / count, count };
};

interface FamilyShapeMatch {
  nearContainment: number;
  coverageRatio: number;
  supportCount: number;
  dx: number;
  dy: number;
}

const measurePrototypeMaskMatch = (
  designMask: Uint8Array,
  screenshotMask: Uint8Array,
  width: number,
  height: number,
): FamilyShapeMatch | undefined => {
  const designCentroid = maskCentroid(designMask, width, height);
  const screenshotCentroid = maskCentroid(screenshotMask, width, height);
  if (!designCentroid || !screenshotCentroid) return undefined;
  const centerDx = Math.round(screenshotCentroid.x - designCentroid.x);
  const centerDy = Math.round(screenshotCentroid.y - designCentroid.y);
  const candidates = new Map<string, { dx: number; dy: number }>();
  // 窓が object の端を切ると重心差は真の移動より小さく出る。
  // ±1 だけでは切り取り誤差を取りこぼすので、重心推定の周りを±2まで見る。
  for (let oy = -2; oy <= 2; oy++) {
    for (let ox = -2; ox <= 2; ox++) {
      const dx = Math.max(
        -MULTI_TOKEN_MAX_SHIFT_PX,
        Math.min(MULTI_TOKEN_MAX_SHIFT_PX, centerDx + ox),
      );
      const dy = Math.max(
        -MULTI_TOKEN_MAX_SHIFT_PX,
        Math.min(MULTI_TOKEN_MAX_SHIFT_PX, centerDy + oy),
      );
      candidates.set(`${dx},${dy}`, { dx, dy });
    }
  }
  candidates.set("0,0", { dx: 0, dy: 0 });
  let best: (FamilyShapeMatch & { score: number }) | undefined;
  // 距離変換は平行移動で値ごと動く。shift ごとに mask と Chamfer を
  // 作り直すと fixture 全体で指数関数的に重いので、元 mask の距離場を
  // 座標ずらしで読む。結果は shiftedMask を実体化した場合と同じ。
  const designDistance = chamferDistanceToMask(designMask, width, height);
  const screenshotDistance = chamferDistanceToMask(screenshotMask, width, height);
  for (const { dx, dy } of candidates.values()) {
    let designCount = 0;
    let screenshotCount = 0;
    let intersection = 0;
    let designNearCount = 0;
    let shiftedNearCount = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = y * width + x;
        const sourceX = x + dx;
        const sourceY = y + dy;
        const shifted =
          sourceX >= 0 && sourceX < width && sourceY >= 0 && sourceY < height
            ? screenshotMask[sourceY * width + sourceX]
            : 0;
        if (designMask[index]) {
          designCount++;
          if (
            sourceX >= 0 &&
            sourceX < width &&
            sourceY >= 0 &&
            sourceY < height &&
            screenshotDistance[sourceY * width + sourceX] <= 2.25
          ) {
            designNearCount++;
          }
        }
        if (shifted) {
          screenshotCount++;
          if (designDistance[index] <= 2.25) shiftedNearCount++;
        }
        if (designMask[index] && shifted) intersection++;
      }
    }
    if (designCount === 0 || screenshotCount === 0) continue;
    const designNear = designNearCount / designCount;
    const screenshotNear = shiftedNearCount / screenshotCount;
    const union = designCount + screenshotCount - intersection;
    const f1 = union === 0 ? 0 : intersection / union;
    const nearContainment = Math.min(designNear, screenshotNear);
    const score = nearContainment + f1;
    if (!best || score > best.score) {
      best = {
        nearContainment,
        coverageRatio:
          Math.min(designCount, screenshotCount) / Math.max(designCount, screenshotCount),
        supportCount: Math.min(designCount, screenshotCount),
        dx,
        dy,
        score,
      };
    }
  }
  return best;
};

const classifyMultiTokenRasterizationAtHalo = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  halo: number,
  ignoreMask?: Uint8Array,
): SameTokenRasterEvidence | undefined => {
  const window = resolveRasterWindow(width, height, bbox, halo);
  if (!window) return undefined;
  const sharedBackground = resolveMatchingBackground(
    designPixels,
    screenshotPixels,
    width,
    window,
    ignoreMask,
  );
  const independentBackgrounds =
    sharedBackground === undefined
      ? resolveIndependentBackgrounds(designPixels, screenshotPixels, width, window, ignoreMask)
      : undefined;
  if (sharedBackground === undefined && independentBackgrounds === undefined) return undefined;
  const backgrounds = {
    design: sharedBackground ?? independentBackgrounds?.design,
    screenshot: sharedBackground ?? independentBackgrounds?.screenshot,
  };
  if (backgrounds.design === undefined || backgrounds.screenshot === undefined) return undefined;
  const designPrototypes = collectColorPrototypes(
    designPixels,
    width,
    window,
    backgrounds.design,
    ignoreMask,
  );
  const screenshotPrototypes = collectColorPrototypes(
    screenshotPixels,
    width,
    window,
    backgrounds.screenshot,
    ignoreMask,
  );
  const matches = matchColorPrototypes(designPrototypes, screenshotPrototypes);
  if (matches.length < 2) return undefined;
  const windowWidth = window.right - window.left;
  const windowHeight = window.bottom - window.top;
  const totalPrototypeCount =
    designPrototypes.reduce((sum, prototype) => sum + prototype.count, 0) +
    screenshotPrototypes.reduce((sum, prototype) => sum + prototype.count, 0);
  const dominantMatches = matches.slice(0, 2);
  const dominantCount = dominantMatches.reduce((sum, match) => sum + match.combinedCount, 0);
  if (
    totalPrototypeCount === 0 ||
    dominantCount / totalPrototypeCount < MULTI_TOKEN_DOMINANT_FAMILY_SHARE
  ) {
    return undefined;
  }
  const familyMatches: FamilyShapeMatch[] = [];
  // mask 化では証明対象の色族だけを候補にする。AA や別要素の少数色を
  // prototype として残したまま nearest assignment すると、芯色の画素が
  // 中間色族へ split され、実体より被覆と重心が崩れる。未証明の色は
  // 背景扱いになり、形状が合わなければ containment/F1 で落ちる。
  const designMaskPrototypes = dominantMatches.map((match) => designPrototypes[match.designIndex]);
  const screenshotMaskPrototypes = dominantMatches.map(
    (match) => screenshotPrototypes[match.screenshotIndex],
  );
  for (let familyIndex = 0; familyIndex < dominantMatches.length; familyIndex++) {
    const designMask = buildPrototypeMask(
      designPixels,
      width,
      window,
      backgrounds.design,
      designMaskPrototypes,
      familyIndex,
      ignoreMask,
    );
    const screenshotMask = buildPrototypeMask(
      screenshotPixels,
      width,
      window,
      backgrounds.screenshot,
      screenshotMaskPrototypes,
      familyIndex,
      ignoreMask,
    );
    const shapeMatch = measurePrototypeMaskMatch(
      designMask,
      screenshotMask,
      windowWidth,
      windowHeight,
    );
    if (!shapeMatch) return undefined;
    familyMatches.push(shapeMatch);
  }
  const minimumNearContainment = Math.min(...familyMatches.map((match) => match.nearContainment));
  const minimumCoverageRatio = Math.min(...familyMatches.map((match) => match.coverageRatio));
  const minimumSupport = Math.min(...familyMatches.map((match) => match.supportCount));
  if (
    minimumNearContainment < MULTI_TOKEN_MIN_NEAR_CONTAINMENT ||
    minimumCoverageRatio < MULTI_TOKEN_MIN_COVERAGE_RATIO ||
    minimumSupport < MULTI_TOKEN_MIN_FAMILY_PIXELS
  ) {
    return undefined;
  }
  const designFamilyColors = dominantMatches.map(
    (match) => designPrototypes[match.designIndex].color,
  );
  const screenshotFamilyColors = dominantMatches.map(
    (match) => screenshotPrototypes[match.screenshotIndex].color,
  );
  const onAnyFamilyAxis = (
    color: readonly number[],
    background: readonly number[],
    families: readonly [number, number, number][],
  ): boolean => {
    const endpoints = [background, ...families];
    // 重なり合うアイコンでは、白いチェックと緑丸の AA が bg 経由ではなく
    // family 同士の中間色になる。bg→family だけで見ると正当な合成色を
    // 第三者色と誤認するので、endpoint の全ペアを色域の辺として検分する。
    for (let left = 0; left < endpoints.length; left += 1) {
      for (let right = left + 1; right < endpoints.length; right += 1) {
        const projection = blendAlphaAndResidual(color, endpoints[left], endpoints[right]);
        if (projection.residual <= 16 && projection.alpha >= -0.05 && projection.alpha <= 1.2) {
          return true;
        }
      }
    }
    return false;
  };
  // 形状が合う支配色族のそばへ第三者色を足しても、family mask には
  // 載らず証明を弱めない。proof を窓全体の救済へ使う以上、変わった
  // 画素は両側とも検分済み色族の bg→fg 軸へ乗ることを要求する。
  for (let y = window.top; y < window.bottom; y += 1) {
    for (let x = window.left; x < window.right; x += 1) {
      const index = y * width + x;
      if (ignoreMask?.[index]) continue;
      const designColor = colorAt(designPixels, index);
      const screenshotColor = colorAt(screenshotPixels, index);
      if (maxChannelDelta(designColor, screenshotColor) <= CHANNEL_TOLERANCE) continue;
      if (
        !onAnyFamilyAxis(designColor, backgrounds.design, designFamilyColors) ||
        !onAnyFamilyAxis(screenshotColor, backgrounds.screenshot, screenshotFamilyColors)
      ) {
        return undefined;
      }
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
  const dominant = dominantMatches[0];
  return {
    classification: "same-token-rasterization",
    changedPixelCount,
    backgroundHex: toHex(backgrounds.design),
    ...(maxChannelDelta(backgrounds.design, backgrounds.screenshot) > 0
      ? { screenshotBackgroundHex: toHex(backgrounds.screenshot) }
      : {}),
    foregroundHex: toHex(designPrototypes[dominant.designIndex].color),
    inkCoverageDelta: 1 - minimumCoverageRatio,
    inkLimit: 1 - MULTI_TOKEN_MIN_COVERAGE_RATIO,
    proofHalo: halo,
    multiToken: {
      familyCount: dominantMatches.length,
      minimumNearContainment,
      minimumCoverageRatio,
      families: dominantMatches.map((match, familyIndex) => ({
        designHex: toHex(designPrototypes[match.designIndex].color),
        screenshotHex: toHex(screenshotPrototypes[match.screenshotIndex].color),
        dx: familyMatches[familyIndex]?.dx ?? 0,
        dy: familyMatches[familyIndex]?.dy ?? 0,
      })),
    },
  };
};

// ── 孤立インク成分の形状証明 (designdiff#376) ──────────────────────────
// 差分クラスタはアイコンやグリフの縁で数画素へ裂ける。裂けた bbox だけを
// 見ると色面の欠落に見えるが、連結成分へ復元すると同じ輪郭が数 px ずれた
// だけと分かる。太さ違いは往復 containment とインク量で落ち、別要素の
// 色違いを匿わないよう、色が違う一致は孤立したアイコン規模へ限る。
// 丸アイコンや pill アイコンは差分片の中心から 20px 以上広がる。
// 40px では探索窓の端で切れて成分自体が除外される。大移動の探索幅
// (32px) を見込んでも十分な 48px を確保する。
const SHAPE_COMPONENT_PAD_PX = 48;
const SHAPE_COMPONENT_MAX_SHIFT_PX = 32;
const SHAPE_COMPONENT_COMPACT_SHIFT_PX = 10;
const SHAPE_COMPONENT_MAX_RECOLORED_SHIFT_PX = 4;
const SHAPE_COMPONENT_EXTENDED_NEAR_CONTAINMENT = 0.9;
const SHAPE_COMPONENT_EXTENDED_OVERLAP = 0.6;
// 薄色ページ (白との差が 10-20 輝度) はインクではなく背景面。
// 12 だと白いカードとの境界でページ全体が連結し、アイコン形状へ
// 背景を混入させる。文字・アイコンの芯は実測で 40 以上離れる。
const SHAPE_COMPONENT_MIN_INK_DELTA = 40;
const SHAPE_COMPONENT_MIN_NEAR_CONTAINMENT = 0.78;
const SHAPE_COMPONENT_MIN_OVERLAP = 0.45;
const SHAPE_COMPONENT_MIN_MASS_RATIO = 0.75;
const SHAPE_COMPONENT_MIN_PIXELS = 40;
const SHAPE_COMPONENT_MAX_DIMENSION_DELTA = 4;
const SHAPE_COMPONENT_RECOLOR_COSINE = 0.75;
// 色変わりを許すのは、core が残らない小さな線画アイコンだけ。
// ベタ面や大きなアイコンは core 色を直接読めるので、同じ形でも
// 色相置換をラスタライザ差へ逃がさない。
const SHAPE_COMPONENT_MAX_RECOLORED_DIMENSION = 24;
const SHAPE_COMPONENT_MAX_RECOLORED_PIXELS = 150;

interface ShapeComponent {
  points: { x: number; y: number }[];
  left: number;
  top: number;
  right: number;
  bottom: number;
  meanColor: [number, number, number];
  touchesEdge: boolean;
}

interface ShapeComponentWindow {
  left: number;
  top: number;
  width: number;
  height: number;
  backgroundLuminance: number;
  backgroundColor: [number, number, number];
  components: ShapeComponent[];
}

const measureShapeComponentWindow = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  ignoreMask?: Uint8Array,
): ShapeComponentWindow | undefined => {
  const left = Math.max(0, Math.floor(bbox.x) - SHAPE_COMPONENT_PAD_PX);
  const top = Math.max(0, Math.floor(bbox.y) - SHAPE_COMPONENT_PAD_PX);
  const right = Math.min(width, Math.ceil(bbox.x + bbox.w) + SHAPE_COMPONENT_PAD_PX);
  const bottom = Math.min(height, Math.ceil(bbox.y + bbox.h) + SHAPE_COMPONENT_PAD_PX);
  const localWidth = right - left;
  const localHeight = bottom - top;
  if (localWidth < 16 || localHeight < 16) return undefined;
  const luminanceSamples: { luminance: number; color: [number, number, number] }[] = [];
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const index = y * width + x;
      if (ignoreMask?.[index]) continue;
      const color = colorAt(pixels, index);
      luminanceSamples.push({
        luminance: (color[0] + color[1] + color[2]) / 3,
        color: [color[0], color[1], color[2]],
      });
    }
  }
  if (luminanceSamples.length < 100) return undefined;
  luminanceSamples.sort((a, b) => b.luminance - a.luminance);
  const luminances = luminanceSamples.map((sample) => sample.luminance);
  const brightestCount = Math.max(1, Math.ceil(luminances.length * 0.2));
  const brightest =
    luminances.slice(0, brightestCount).reduce((sum, value) => sum + value, 0) / brightestCount;
  const darkestCount = Math.max(1, Math.ceil(luminances.length * 0.2));
  const darkest =
    luminances.slice(-darkestCount).reduce((sum, value) => sum + value, 0) / darkestCount;
  // インクは疎なので、上下20%の平均差だけでは背景側が分からない。
  // 白背景に細線だけがある窓でも下位20%は背景色へ埋まり、明暗を逆読み
  // すると背景そのものをインクへ立てる。明暗の向きだけは多数派に近い
  // 中央値で決め、抽出は支配背景の極値側からの差で行う。
  const medianIndex = Math.floor(luminances.length / 2);
  const median = luminances[medianIndex] ?? brightest;
  const darkOnLight = median >= 128;
  const backgroundLuminance = darkOnLight ? brightest : darkest;
  const backgroundColor = luminanceSamples[medianIndex]?.color ?? [255, 255, 255];
  const ink = new Uint8Array(localWidth * localHeight);
  for (let y = 0; y < localHeight; y += 1) {
    for (let x = 0; x < localWidth; x += 1) {
      const imageX = left + x;
      const imageY = top + y;
      const index = imageY * width + imageX;
      if (ignoreMask?.[index]) continue;
      const color = colorAt(pixels, index);
      const luminance = (color[0] + color[1] + color[2]) / 3;
      const delta = darkOnLight ? brightest - luminance : luminance - darkest;
      const channelSpread =
        Math.max(color[0], color[1], color[2]) - Math.min(color[0], color[1], color[2]);
      // 緑や黄のアイコンは、縁が薄まると輝度では薄色ページへ近づく。
      // 一方でチャネル差は背景の微細な tint より大きく残る。輝度だけで
      // 抽出すると色付き成分の縁だけが欠け、同じ形なのに寸法が縮む。
      if (delta >= SHAPE_COMPONENT_MIN_INK_DELTA || channelSpread >= 16) {
        ink[y * localWidth + x] = 1;
      }
    }
  }
  const visited = new Uint8Array(ink.length);
  const components: ShapeComponent[] = [];
  const stack: number[] = [];
  for (let start = 0; start < ink.length; start += 1) {
    if (ink[start] === 0 || visited[start] === 1) continue;
    const points: { x: number; y: number }[] = [];
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let minX = localWidth;
    let minY = localHeight;
    let maxX = -1;
    let maxY = -1;
    stack.push(start);
    visited[start] = 1;
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined) break;
      const y = Math.floor(current / localWidth);
      const x = current - y * localWidth;
      points.push({ x, y });
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      const color = colorAt(pixels, (top + y) * width + left + x);
      sumR += color[0];
      sumG += color[1];
      sumB += color[2];
      const neighbors = [
        x > 0 ? current - 1 : -1,
        x < localWidth - 1 ? current + 1 : -1,
        y > 0 ? current - localWidth : -1,
        y < localHeight - 1 ? current + localWidth : -1,
      ];
      for (const next of neighbors) {
        if (next >= 0 && ink[next] === 1 && visited[next] === 0) {
          visited[next] = 1;
          stack.push(next);
        }
      }
    }
    if (points.length < 3) continue;
    components.push({
      points,
      left: minX,
      top: minY,
      right: maxX + 1,
      bottom: maxY + 1,
      meanColor: [sumR / points.length, sumG / points.length, sumB / points.length],
      touchesEdge: minX === 0 || minY === 0 || maxX === localWidth - 1 || maxY === localHeight - 1,
    });
  }
  return {
    left,
    top,
    width: localWidth,
    height: localHeight,
    backgroundLuminance,
    backgroundColor,
    components,
  };
};

const componentMask = (component: ShapeComponent, width: number, height: number): Uint8Array => {
  const mask = new Uint8Array(width * height);
  for (const point of component.points) mask[point.y * width + point.x] = 1;
  return mask;
};

interface ShapeComponentGeometry {
  width: number;
  height: number;
  mask: Uint8Array;
  // 0 は成分画素、1 は 2px 以内、255 はそれ以外。形状対応ではこの3値しか
  // 見ないため、距離を Float64 のまま成分数分だけ保持しない。
  proximity: Uint8Array;
}

// 同じ行内の成分対応は design×screenshot の組で膨らむ。成分ごとの mask と
// 距離変換は窓の中で不変なので、弱参照へ置いて組ごとの再計算を避ける。
const shapeComponentGeometryCache = new WeakMap<ShapeComponent, ShapeComponentGeometry>();

const componentGeometry = (
  component: ShapeComponent,
  window: ShapeComponentWindow,
): ShapeComponentGeometry => {
  const cached = shapeComponentGeometryCache.get(component);
  if (cached?.width === window.width && cached.height === window.height) return cached;
  const mask = componentMask(component, window.width, window.height);
  const distance = chamferDistanceToMask(mask, window.width, window.height);
  const proximity = new Uint8Array(distance.length);
  for (let index = 0; index < distance.length; index += 1) {
    proximity[index] = distance[index] === 0 ? 0 : distance[index] <= 2 ? 1 : 255;
  }
  const geometry = { width: window.width, height: window.height, mask, proximity };
  shapeComponentGeometryCache.set(component, geometry);
  return geometry;
};

const measureComponentBinaryCorrelation = (
  designComponent: ShapeComponent,
  screenshotComponent: ShapeComponent,
  screenshotWindow: ShapeComponentWindow,
  dx: number,
  dy: number,
): number => {
  const screenshotMask = componentGeometry(screenshotComponent, screenshotWindow).mask;
  let overlap = 0;
  for (const point of designComponent.points) {
    const x = point.x + dx;
    const y = point.y + dy;
    if (x < 0 || y < 0 || x >= screenshotWindow.width || y >= screenshotWindow.height) continue;
    if (screenshotMask[y * screenshotWindow.width + x] === 1) overlap += 1;
  }
  return overlap / Math.sqrt(designComponent.points.length * screenshotComponent.points.length);
};

const componentCentroid = (
  component: ShapeComponent,
): { x: number; y: number; count: number } | undefined => {
  if (component.points.length === 0) return undefined;
  let sumX = 0;
  let sumY = 0;
  for (const point of component.points) {
    sumX += point.x;
    sumY += point.y;
  }
  return {
    x: sumX / component.points.length,
    y: sumY / component.points.length,
    count: component.points.length,
  };
};

const measureComponentShapeMatch = (
  designWindow: ShapeComponentWindow,
  designComponent: ShapeComponent,
  screenshotWindow: ShapeComponentWindow,
  screenshotComponent: ShapeComponent,
): { dx: number; dy: number; nearContainment: number; overlap: number } | undefined => {
  const designGeometry = componentGeometry(designComponent, designWindow);
  const screenshotGeometry = componentGeometry(screenshotComponent, screenshotWindow);
  const designProximity = designGeometry.proximity;
  const screenshotProximity = screenshotGeometry.proximity;
  let best:
    | { dx: number; dy: number; nearContainment: number; overlap: number; overlapScore: number }
    | undefined;
  // mask 全体を舐める centroid は成分対応の組数だけ重複する。mask は
  // component.points から一意に作っているので、重心は点列から同じ値で取れる。
  const designCentroid = componentCentroid(designComponent);
  const screenshotCentroid = componentCentroid(screenshotComponent);
  if (!designCentroid || !screenshotCentroid) return undefined;
  const centerDx = Math.round(screenshotCentroid.x - designCentroid.x);
  const centerDy = Math.round(screenshotCentroid.y - designCentroid.y);
  const candidates = new Map<string, { dx: number; dy: number }>();
  // 端に触れる成分は候補から外しているので、同じ形なら重心差は真の移動へ
  // ほぼ一致する。±32 を全探索すると 1 成分ペアだけで数千シフトを舐め、
  // 実 fixture の比較が秒単位で重くなる。重心の丸め誤差だけを ±2 で見る。
  for (let oy = -2; oy <= 2; oy += 1) {
    for (let ox = -2; ox <= 2; ox += 1) {
      const dx = Math.max(
        -SHAPE_COMPONENT_MAX_SHIFT_PX,
        Math.min(SHAPE_COMPONENT_MAX_SHIFT_PX, centerDx + ox),
      );
      const dy = Math.max(
        -SHAPE_COMPONENT_MAX_SHIFT_PX,
        Math.min(SHAPE_COMPONENT_MAX_SHIFT_PX, centerDy + oy),
      );
      candidates.set(`${dx},${dy}`, { dx, dy });
    }
  }
  candidates.set("0,0", { dx: 0, dy: 0 });
  for (const { dx, dy } of candidates.values()) {
    let designNear = 0;
    let designOverlap = 0;
    for (const point of designComponent.points) {
      const x = point.x + dx;
      const y = point.y + dy;
      const proximity =
        x >= 0 && y >= 0 && x < screenshotWindow.width && y < screenshotWindow.height
          ? screenshotProximity[y * screenshotWindow.width + x]
          : 255;
      if (proximity <= 1) designNear += 1;
      if (proximity === 0) designOverlap += 1;
    }
    let screenshotNear = 0;
    let screenshotOverlap = 0;
    for (const point of screenshotComponent.points) {
      const x = point.x - dx;
      const y = point.y - dy;
      const proximity =
        x >= 0 && y >= 0 && x < designWindow.width && y < designWindow.height
          ? designProximity[y * designWindow.width + x]
          : 255;
      if (proximity <= 1) screenshotNear += 1;
      if (proximity === 0) screenshotOverlap += 1;
    }
    const nearContainment = Math.min(
      designNear / designComponent.points.length,
      screenshotNear / screenshotComponent.points.length,
    );
    const overlap = Math.min(
      designOverlap / designComponent.points.length,
      screenshotOverlap / screenshotComponent.points.length,
    );
    if (
      best === undefined ||
      nearContainment > best.nearContainment ||
      (nearContainment === best.nearContainment && overlap > best.overlapScore)
    ) {
      best = { dx, dy, nearContainment, overlap, overlapScore: overlap };
    }
  }
  if (!best) return undefined;
  return { dx: best.dx, dy: best.dy, nearContainment: best.nearContainment, overlap: best.overlap };
};

// 同色証明では、平行移動後に重なった芯が本当に同色かを見る。
// 形状だけ合う線を 1-2ch だけ違うトークンへ引き直した場合、輪郭と
// 質量は完全一致する。AA 縁は被覆差で揺れるが、芯の重なりまで全て
// ずれることはないので、重なり画素の一致率でトークン差を分ける。
const SHAPE_COMPONENT_MIN_OVERLAP_COLOR_MATCH = 0.25;

const measureOverlapColorConsistency = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  designWindow: ShapeComponentWindow,
  designComponent: ShapeComponent,
  screenshotWindow: ShapeComponentWindow,
  screenshotComponent: ShapeComponent,
  dx: number,
  dy: number,
): number => {
  const screenshotMask = componentGeometry(screenshotComponent, screenshotWindow).mask;
  let overlap = 0;
  let matching = 0;
  for (const point of designComponent.points) {
    const screenshotX = point.x + dx;
    const screenshotY = point.y + dy;
    if (
      screenshotX < 0 ||
      screenshotY < 0 ||
      screenshotX >= screenshotWindow.width ||
      screenshotY >= screenshotWindow.height ||
      screenshotMask[screenshotY * screenshotWindow.width + screenshotX] === 0
    ) {
      continue;
    }
    overlap++;
    const designColor = colorAt(
      designPixels,
      (designWindow.top + point.y) * width + designWindow.left + point.x,
    );
    const screenshotColor = colorAt(
      screenshotPixels,
      (screenshotWindow.top + screenshotY) * width + screenshotWindow.left + screenshotX,
    );
    if (maxChannelDelta(designColor, screenshotColor) <= 1) matching++;
  }
  return overlap === 0 ? 0 : matching / overlap;
};

const chromaMagnitude = (color: readonly number[]): number => {
  const mean = (color[0] + color[1] + color[2]) / 3;
  return Math.hypot(color[0] - mean, color[1] - mean, color[2] - mean);
};

const meanLuminance = (color: readonly number[]): number => (color[0] + color[1] + color[2]) / 3;

// 無彩色の chroma は 0 なので、cosine は向きを証拠にできない。
// AA で平均輝度が前後する同じグレー文字まで「色相不明=色置換」と読むと、
// 横方向へ進んだ本文の形状証明が全部 recolored shift cap へ落ちる。
const SHAPE_COMPONENT_ACHROMATIC_CHROMA = 8;
const SHAPE_COMPONENT_ACHROMATIC_LUMINANCE_TOLERANCE = 24;

const normalizedChroma = (color: readonly number[]): [number, number, number] => {
  const mean = (color[0] + color[1] + color[2]) / 3;
  const chroma: [number, number, number] = [color[0] - mean, color[1] - mean, color[2] - mean];
  const length = Math.hypot(chroma[0], chroma[1], chroma[2]);
  return length === 0 ? [0, 0, 0] : [chroma[0] / length, chroma[1] / length, chroma[2] / length];
};

const TEXT_TRANSLATION_COMPONENT_MIN_PIXELS = 12;
const TEXT_TRANSLATION_COMPONENT_MAX_PIXELS = 200;
const TEXT_TRANSLATION_COMPONENT_MAX_WIDTH = 32;
const TEXT_TRANSLATION_MIN_HEIGHT = 4;
const TEXT_TRANSLATION_MAX_HEIGHT = 24;
const TEXT_TRANSLATION_MIN_MATCHED_COMPONENTS = 3;
const TEXT_TRANSLATION_MIN_COVERED_MASS_RATIO = 0.5;

interface ShapeComponentTranslationMatch {
  designComponent: ShapeComponent;
  screenshotComponent: ShapeComponent;
  match: { dx: number; dy: number; nearContainment: number; overlap: number };
  massRatio: number;
}

// 1 グリフが複数の連結成分へ割れることがあるため、孤立成分証明だけでは
// 行内テキストの進行量差を扱えない。複数成分が同じ移動量・同色・同形で
// 揃う時だけ、単独の類似片ではなく行全体の平行移動として証明する。
const measureSharedTextComponentTranslation = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  designWindow: ShapeComponentWindow,
  screenshotWindow: ShapeComponentWindow,
):
  | {
      designComponent: ShapeComponent;
      screenshotComponent: ShapeComponent;
      match: { dx: number; dy: number; nearContainment: number; overlap: number };
      massRatio: number;
      matchedComponentCount: number;
      matches: ShapeComponentTranslationMatch[];
    }
  | undefined => {
  const textComponents = (window: ShapeComponentWindow): ShapeComponent[] =>
    window.components.filter((component) => {
      const componentWidth = component.right - component.left;
      const componentHeight = component.bottom - component.top;
      return (
        !component.touchesEdge &&
        component.points.length >= TEXT_TRANSLATION_COMPONENT_MIN_PIXELS &&
        component.points.length <= TEXT_TRANSLATION_COMPONENT_MAX_PIXELS &&
        componentWidth <= TEXT_TRANSLATION_COMPONENT_MAX_WIDTH &&
        componentHeight >= TEXT_TRANSLATION_MIN_HEIGHT &&
        componentHeight <= TEXT_TRANSLATION_MAX_HEIGHT
      );
    });
  const designComponents = textComponents(designWindow);
  const screenshotComponents = textComponents(screenshotWindow);
  if (
    designComponents.length < TEXT_TRANSLATION_MIN_MATCHED_COMPONENTS ||
    screenshotComponents.length < TEXT_TRANSLATION_MIN_MATCHED_COMPONENTS
  ) {
    return undefined;
  }
  const candidates: ShapeComponentTranslationMatch[] = [];
  for (const designComponent of designComponents) {
    for (const screenshotComponent of screenshotComponents) {
      const massRatio =
        Math.min(designComponent.points.length, screenshotComponent.points.length) /
        Math.max(designComponent.points.length, screenshotComponent.points.length);
      if (
        massRatio < SHAPE_COMPONENT_MIN_MASS_RATIO ||
        Math.abs(
          designComponent.right -
            designComponent.left -
            (screenshotComponent.right - screenshotComponent.left),
        ) > SHAPE_COMPONENT_MAX_DIMENSION_DELTA ||
        Math.abs(
          designComponent.bottom -
            designComponent.top -
            (screenshotComponent.bottom - screenshotComponent.top),
        ) > SHAPE_COMPONENT_MAX_DIMENSION_DELTA
      ) {
        continue;
      }
      const designChroma = normalizedChroma(designComponent.meanColor);
      const screenshotChroma = normalizedChroma(screenshotComponent.meanColor);
      const chromaCosine =
        designChroma[0] * screenshotChroma[0] +
        designChroma[1] * screenshotChroma[1] +
        designChroma[2] * screenshotChroma[2];
      const bothAchromatic =
        chromaMagnitude(designComponent.meanColor) < SHAPE_COMPONENT_ACHROMATIC_CHROMA &&
        chromaMagnitude(screenshotComponent.meanColor) < SHAPE_COMPONENT_ACHROMATIC_CHROMA;
      const achromaticRecolor =
        bothAchromatic &&
        Math.abs(
          meanLuminance(designComponent.meanColor) - meanLuminance(screenshotComponent.meanColor),
        ) > SHAPE_COMPONENT_ACHROMATIC_LUMINANCE_TOLERANCE;
      const recolored = bothAchromatic
        ? achromaticRecolor
        : chromaCosine < SHAPE_COMPONENT_RECOLOR_COSINE;
      if (recolored) continue;
      // 寸法・質量・色の安い否定を先に済ませる。繰り返しグリフでは
      // 成分数の二乗だけ組が出るため、形状走査を全組へ掛けると proof が
      // 成功しない窓でも比較全体の律速になる。
      const match = measureComponentShapeMatch(
        designWindow,
        designComponent,
        screenshotWindow,
        screenshotComponent,
      );
      if (!match || Math.abs(match.dy) > 2 || Math.abs(match.dx) < 5) continue;
      if (
        match.nearContainment < SHAPE_COMPONENT_MIN_NEAR_CONTAINMENT ||
        match.overlap < SHAPE_COMPONENT_MIN_OVERLAP
      ) {
        continue;
      }
      const colorConsistency = measureOverlapColorConsistency(
        designPixels,
        screenshotPixels,
        width,
        designWindow,
        designComponent,
        screenshotWindow,
        screenshotComponent,
        match.dx,
        match.dy,
      );
      if (colorConsistency < SHAPE_COMPONENT_MIN_OVERLAP_COLOR_MATCH) continue;
      candidates.push({ designComponent, screenshotComponent, match, massRatio });
    }
  }
  const groups = new Map<string, ShapeComponentTranslationMatch[]>();
  for (const match of candidates) {
    const key = `${match.match.dx},${match.match.dy}`;
    const group = groups.get(key);
    if (group) group.push(match);
    else groups.set(key, [match]);
  }
  // 同じグリフが行内へ繰り返し出ると、1成分ずつ最良を選ぶだけでは
  // 隣の同形グリフへ周期的な誤対応を取り、正しい共通移動が多数派に
  // ならない。shift ごとに design/screenshot の成分を一意へ割り当て、
  // 最も多くの成分を説明する共通移動だけを採用する。
  const selectUniquePairs = (
    group: readonly ShapeComponentTranslationMatch[],
  ): ShapeComponentTranslationMatch[] => {
    const sorted = [...group].sort(
      (left, right) =>
        right.match.nearContainment - left.match.nearContainment ||
        right.match.overlap - left.match.overlap ||
        right.massRatio - left.massRatio,
    );
    const usedDesign = new Set<ShapeComponent>();
    const usedScreenshot = new Set<ShapeComponent>();
    const selected: ShapeComponentTranslationMatch[] = [];
    for (const match of sorted) {
      if (usedDesign.has(match.designComponent) || usedScreenshot.has(match.screenshotComponent)) {
        continue;
      }
      usedDesign.add(match.designComponent);
      usedScreenshot.add(match.screenshotComponent);
      selected.push(match);
    }
    return selected;
  };
  let bestGroup: ShapeComponentTranslationMatch[] | undefined;
  for (const group of groups.values()) {
    const uniqueGroup = selectUniquePairs(group);
    const mass = uniqueGroup.reduce((sum, match) => sum + match.designComponent.points.length, 0);
    const bestMass =
      bestGroup?.reduce((sum, match) => sum + match.designComponent.points.length, 0) ?? 0;
    if (
      bestGroup === undefined ||
      uniqueGroup.length > bestGroup.length ||
      (uniqueGroup.length === bestGroup.length && mass > bestMass)
    ) {
      bestGroup = uniqueGroup;
    }
  }
  if (!bestGroup || bestGroup.length < TEXT_TRANSLATION_MIN_MATCHED_COMPONENTS) return undefined;
  const matchedDesignMass = bestGroup.reduce(
    (sum, match) => sum + match.designComponent.points.length,
    0,
  );
  const matchedScreenshotMass = bestGroup.reduce(
    (sum, match) => sum + match.screenshotComponent.points.length,
    0,
  );
  const totalDesignMass = designComponents.reduce(
    (sum, component) => sum + component.points.length,
    0,
  );
  const totalScreenshotMass = screenshotComponents.reduce(
    (sum, component) => sum + component.points.length,
    0,
  );
  if (
    matchedDesignMass / Math.max(1, totalDesignMass) < TEXT_TRANSLATION_MIN_COVERED_MASS_RATIO ||
    matchedScreenshotMass / Math.max(1, totalScreenshotMass) <
      TEXT_TRANSLATION_MIN_COVERED_MASS_RATIO
  ) {
    return undefined;
  }
  const representative = bestGroup.reduce((best, match) =>
    match.designComponent.points.length > best.designComponent.points.length ? match : best,
  );
  return { ...representative, matchedComponentCount: bestGroup.length, matches: bestGroup };
};

export const classifyShapeComponentRasterization = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  ignoreMask?: Uint8Array,
): SameTokenRasterEvidence | undefined => {
  const designWindow = measureShapeComponentWindow(designPixels, width, height, bbox, ignoreMask);
  const screenshotWindow = measureShapeComponentWindow(
    screenshotPixels,
    width,
    height,
    bbox,
    ignoreMask,
  );
  if (!designWindow || !screenshotWindow) return undefined;
  const intersectsDiff = (window: ShapeComponentWindow, component: ShapeComponent): boolean => {
    // 差分 bbox は消失側と出現側の和集合なので、輪郭の内側や移動前の
    // 空白だけを拾うことがある。成分の実画素がその矩形へ入ることまで
    // 要求すると、同じ形の片側だけを示す差分片で証明対象そのものを
    // 候補から外してしまう。成分の外接矩形が差分へ重なれば候補にする。
    const left = window.left + component.left;
    const top = window.top + component.top;
    const right = window.left + component.right;
    const bottom = window.top + component.bottom;
    return left < bbox.x + bbox.w && right > bbox.x && top < bbox.y + bbox.h && bottom > bbox.y;
  };
  const buildShapeEvidence = (
    designComponent: ShapeComponent,
    screenshotComponent: ShapeComponent,
    match: { dx: number; dy: number; nearContainment: number; overlap: number },
    massRatio: number,
    recolored: boolean,
    matchedPairs: readonly {
      designComponent: ShapeComponent;
      screenshotComponent: ShapeComponent;
    }[] = [{ designComponent, screenshotComponent }],
    matchedComponentCount?: number,
  ): SameTokenRasterEvidence | undefined => {
    const window = resolveRasterWindow(width, height, bbox, HALO_PX);
    if (!window) return undefined;
    const changedPixelCount = countChangedPixels(
      designPixels,
      screenshotPixels,
      width,
      window,
      ignoreMask,
    );
    if (changedPixelCount === 0) return undefined;
    // 形状証明が救済するのは、一致した成分とその AA 縁だけである。
    // 成分から離れた場所に別の画素差があれば、その proof で領域全体を
    // 救済できない。移動差は旧位置と新位置の両方へ出るため、両側の
    // 成分を平行移動前後の和として覆う。
    const proofWidth = window.right - window.left;
    const proofHeight = window.bottom - window.top;
    const coreCovered = new Uint8Array(proofWidth * proofHeight);
    const markComponent = (
      componentWindow: ShapeComponentWindow,
      component: ShapeComponent,
    ): void => {
      for (const point of component.points) {
        const x = componentWindow.left + point.x - window.left;
        const y = componentWindow.top + point.y - window.top;
        if (x >= 0 && y >= 0 && x < proofWidth && y < proofHeight) {
          coreCovered[y * proofWidth + x] = 1;
        }
      }
    };
    for (const pair of matchedPairs) {
      markComponent(designWindow, pair.designComponent);
      markComponent(screenshotWindow, pair.screenshotComponent);
    }
    const covered = new Uint8Array(coreCovered);
    for (let y = 0; y < proofHeight; y += 1) {
      for (let x = 0; x < proofWidth; x += 1) {
        if (coreCovered[y * proofWidth + x] === 0) continue;
        for (let oy = -2; oy <= 2; oy += 1) {
          for (let ox = -2; ox <= 2; ox += 1) {
            const nx = x + ox;
            const ny = y + oy;
            if (nx >= 0 && ny >= 0 && nx < proofWidth && ny < proofHeight) {
              covered[ny * proofWidth + nx] = 1;
            }
          }
        }
      }
    }
    let unexplainedChangedPixels = 0;
    for (let y = window.top; y < window.bottom; y += 1) {
      for (let x = window.left; x < window.right; x += 1) {
        const index = y * width + x;
        if (ignoreMask?.[index]) continue;
        if (
          maxChannelDelta(colorAt(designPixels, index), colorAt(screenshotPixels, index)) <=
          CHANNEL_TOLERANCE
        ) {
          continue;
        }
        if (covered[(y - window.top) * proofWidth + (x - window.left)] === 0) {
          unexplainedChangedPixels += 1;
        }
      }
    }
    // capture 補正の境界や弱い AA 揺らぎは、抽出した core の外へ数画素
    // 残る。それは許しても、成分と関係ない差分が差分全体の1割を越える
    // 窓では形状証明を領域全体へ広げない。
    if (unexplainedChangedPixels > Math.max(8, changedPixelCount * 0.1)) return undefined;
    const correlation = measureComponentBinaryCorrelation(
      designComponent,
      screenshotComponent,
      screenshotWindow,
      match.dx,
      match.dy,
    );
    return {
      classification: "same-token-rasterization",
      changedPixelCount,
      backgroundHex: toHex(designWindow.backgroundColor.map((value) => Math.round(value))),
      foregroundHex: toHex(designComponent.meanColor.map((value) => Math.round(value))),
      inkCoverageDelta: 1 - massRatio,
      inkLimit: 1 - SHAPE_COMPONENT_MIN_MASS_RATIO,
      proofHalo: HALO_PX,
      contentOffset: {
        dx: match.dx,
        dy: match.dy,
        peak: correlation,
        ...(Math.abs(match.dx) >= SHAPE_COMPONENT_MAX_SHIFT_PX ? { clippedX: true } : {}),
        ...(Math.abs(match.dy) >= SHAPE_COMPONENT_MAX_SHIFT_PX ? { clippedY: true } : {}),
      },
      shapeComponent: {
        dx: match.dx,
        dy: match.dy,
        nearContainment: match.nearContainment,
        overlap: match.overlap,
        massRatio,
        recolored,
        ...(matchedComponentCount !== undefined ? { matchedComponentCount } : {}),
      },
    };
  };
  const sharedTextTranslation = measureSharedTextComponentTranslation(
    designPixels,
    screenshotPixels,
    width,
    designWindow,
    screenshotWindow,
  );
  if (sharedTextTranslation) {
    const evidence = buildShapeEvidence(
      sharedTextTranslation.designComponent,
      sharedTextTranslation.screenshotComponent,
      sharedTextTranslation.match,
      sharedTextTranslation.massRatio,
      false,
      sharedTextTranslation.matches,
      sharedTextTranslation.matchedComponentCount,
    );
    if (evidence) return evidence;
  }
  const designCandidates = designWindow.components.filter(
    (component) =>
      !component.touchesEdge &&
      component.points.length >= 12 &&
      intersectsDiff(designWindow, component),
  );
  if (designCandidates.length !== 1) return undefined;
  const designComponent = designCandidates[0];
  let best:
    | {
        component: ShapeComponent;
        match: { dx: number; dy: number; nearContainment: number; overlap: number };
      }
    | undefined;
  const hasLocalChange = (component: ShapeComponent): boolean =>
    component.points.some((point) => {
      const x = screenshotWindow.left + point.x;
      const y = screenshotWindow.top + point.y;
      if (x < 0 || y < 0 || x >= width || y >= height) return false;
      const index = y * width + x;
      if (ignoreMask?.[index]) return false;
      // 同じ形の未変更文字片は、差分の外でも往復 containment が高く出る。
      // 証明に使う成分そのものが実際に変化していなければ、形状が似た
      // 無関係の断片を差分の対応物へ誤認する。少なくとも一部は画素差へ
      // 触れている成分だけを対応候補にする。
      return maxChannelDelta(colorAt(designPixels, index), colorAt(screenshotPixels, index)) > 1;
    });
  for (const screenshotComponent of screenshotWindow.components) {
    if (
      screenshotComponent.touchesEdge ||
      screenshotComponent.points.length < 12 ||
      !hasLocalChange(screenshotComponent)
    ) {
      continue;
    }
    const match = measureComponentShapeMatch(
      designWindow,
      designComponent,
      screenshotWindow,
      screenshotComponent,
    );
    if (!match) continue;
    if (
      best === undefined ||
      match.nearContainment > best.match.nearContainment ||
      (match.nearContainment === best.match.nearContainment && match.overlap > best.match.overlap)
    ) {
      best = { component: screenshotComponent, match };
    }
  }
  if (!best) return undefined;
  const designSize = designComponent.points.length;
  const screenshotSize = best.component.points.length;
  const massRatio = Math.min(designSize, screenshotSize) / Math.max(designSize, screenshotSize);
  if (massRatio < SHAPE_COMPONENT_MIN_MASS_RATIO) return undefined;
  if (
    Math.abs(
      designComponent.right - designComponent.left - (best.component.right - best.component.left),
    ) > SHAPE_COMPONENT_MAX_DIMENSION_DELTA ||
    Math.abs(
      designComponent.bottom - designComponent.top - (best.component.bottom - best.component.top),
    ) > SHAPE_COMPONENT_MAX_DIMENSION_DELTA
  ) {
    return undefined;
  }
  if (
    best.match.nearContainment < SHAPE_COMPONENT_MIN_NEAR_CONTAINMENT ||
    best.match.overlap < SHAPE_COMPONENT_MIN_OVERLAP
  ) {
    return undefined;
  }
  const designChroma = normalizedChroma(designComponent.meanColor);
  const screenshotChroma = normalizedChroma(best.component.meanColor);
  const chromaCosine =
    designChroma[0] * screenshotChroma[0] +
    designChroma[1] * screenshotChroma[1] +
    designChroma[2] * screenshotChroma[2];
  const bothAchromatic =
    chromaMagnitude(designComponent.meanColor) < SHAPE_COMPONENT_ACHROMATIC_CHROMA &&
    chromaMagnitude(best.component.meanColor) < SHAPE_COMPONENT_ACHROMATIC_CHROMA;
  const achromaticRecolor =
    bothAchromatic &&
    Math.abs(meanLuminance(designComponent.meanColor) - meanLuminance(best.component.meanColor)) >
      SHAPE_COMPONENT_ACHROMATIC_LUMINANCE_TOLERANCE;
  const recolored = bothAchromatic
    ? achromaticRecolor
    : chromaCosine < SHAPE_COMPONENT_RECOLOR_COSINE;
  if (recolored) {
    const componentWidth = designComponent.right - designComponent.left;
    const componentHeight = designComponent.bottom - designComponent.top;
    if (
      componentWidth > SHAPE_COMPONENT_MAX_RECOLORED_DIMENSION ||
      componentHeight > SHAPE_COMPONENT_MAX_RECOLORED_DIMENSION ||
      designComponent.points.length > SHAPE_COMPONENT_MAX_RECOLORED_PIXELS ||
      best.component.points.length > SHAPE_COMPONENT_MAX_RECOLORED_PIXELS
    ) {
      return undefined;
    }
  }
  if (!recolored) {
    const colorConsistency = measureOverlapColorConsistency(
      designPixels,
      screenshotPixels,
      width,
      designWindow,
      designComponent,
      screenshotWindow,
      best.component,
      best.match.dx,
      best.match.dy,
    );
    if (colorConsistency < SHAPE_COMPONENT_MIN_OVERLAP_COLOR_MATCH) return undefined;
  }
  const shiftMagnitude = Math.hypot(best.match.dx, best.match.dy);
  // 色まで変わった成分は、位置の一致だけでは配置差と raster 差を分けられない。
  // フォント進行量に伴う数 px のずれまでは孤立アイコンの被覆差として扱えるが、
  // それを超える移動は同色で強い輪郭一致がある時だけ後段へ回す。
  if (recolored && shiftMagnitude > SHAPE_COMPONENT_MAX_RECOLORED_SHIFT_PX) return undefined;
  if (shiftMagnitude > SHAPE_COMPONENT_COMPACT_SHIFT_PX) {
    // 進行量差に連れて動く pill 内アイコンは 20px を超えることがある。
    // 大移動まで形状証明へ任せるのは、色が同じで垂直位置が保たれ、
    // 近似一致ではなく強い輪郭一致が取れる場合だけに限る。
    if (
      recolored ||
      Math.abs(best.match.dy) > 2 ||
      best.match.nearContainment < SHAPE_COMPONENT_EXTENDED_NEAR_CONTAINMENT ||
      best.match.overlap < SHAPE_COMPONENT_EXTENDED_OVERLAP
    ) {
      return undefined;
    }
    // 10px を越える移動は、単独アイコンの配置差ではなく行内テキストの
    // 進行量差に連動している時だけ許す。証明窓の同じ横バンドに、
    // 対象成分とは別の十分な暗色インクが無ければ inline 文脈とみなさない。
    const hasInlineTextContext = (
      window: ShapeComponentWindow,
      component: ShapeComponent,
    ): boolean =>
      window.components.some((other) => {
        if (other === component || other.points.length < 20) return false;
        const otherHeight = other.bottom - other.top;
        const overlap =
          Math.min(other.bottom, component.bottom) - Math.max(other.top, component.top);
        if (otherHeight < 6 || overlap < Math.min(6, otherHeight)) return false;
        const luminance = (other.meanColor[0] + other.meanColor[1] + other.meanColor[2]) / 3;
        return window.backgroundLuminance - luminance >= 48;
      });
    if (
      !hasInlineTextContext(designWindow, designComponent) ||
      !hasInlineTextContext(screenshotWindow, best.component)
    ) {
      return undefined;
    }
  }
  if (recolored) {
    const largeEnough =
      designSize >= SHAPE_COMPONENT_MIN_PIXELS &&
      screenshotSize >= SHAPE_COMPONENT_MIN_PIXELS &&
      designComponent.right - designComponent.left >= 8 &&
      designComponent.bottom - designComponent.top >= 8;
    if (!largeEnough) return undefined;
    // 文字列は数 px 間隔で隣のグリフ成分が並ぶ。色が変わっても形状だけで
    // 通すのは、周囲に別のインク成分が無い孤立アイコンへ限る。
    const hasNeighbor = (window: ShapeComponentWindow, component: ShapeComponent): boolean =>
      window.components.some((other) => {
        if (other === component || other.points.length < 8) return false;
        const otherMeanLuminance =
          (other.meanColor[0] + other.meanColor[1] + other.meanColor[2]) / 3;
        // 影やカード縁の薄いグレーはインク成分へ連なるが、アイコンの
        // 孤立性を決める文字・図形ではない。背景との差が小さい成分は
        // 隣接判定から外す。
        if (Math.abs(window.backgroundLuminance - otherMeanLuminance) < 32) return false;
        const horizontalGap = Math.max(
          0,
          Math.max(other.left, component.left) - Math.min(other.right, component.right),
        );
        const verticalGap = Math.max(
          0,
          Math.max(other.top, component.top) - Math.min(other.bottom, component.bottom),
        );
        return horizontalGap < 6 && verticalGap < 6;
      });
    if (
      hasNeighbor(designWindow, designComponent) ||
      hasNeighbor(screenshotWindow, best.component)
    ) {
      return undefined;
    }
  }
  return buildShapeEvidence(designComponent, best.component, best.match, massRatio, recolored);
};

// ── 全幅の細い区切り線 (designdiff#376) ────────────────────────────────
// 0.5px 級の水平 rule はラスタライザによって 1px の強い線になったり、
// 2 行へ薄く分散したりする。行またぎのレイアウト再配置があると、ずれた
// ままの画素比較では「片側だけの実線」に見える。全幅・周囲平坦・単一の
// トーン落ち込みという強い拘束がそろう時だけ、行プロファイルで同じ線種を
// 証明する。色違いは暗さベクトルの向きで弾き、実線の引き直しや太さ追加は
// 幅とピークの関係で弾く。
const HORIZONTAL_RULE_MIN_WIDTH_RATIO = 0.9;
const HORIZONTAL_RULE_MAX_DIFF_HEIGHT_PX = 2;
const HORIZONTAL_RULE_SEARCH_RADIUS_PX = 10;
const HORIZONTAL_RULE_MAX_SHIFT_PX = 10;
const HORIZONTAL_RULE_MIN_ROW_COVERAGE = 0.8;
const HORIZONTAL_RULE_MIN_PEAK_DARKNESS = 2;
const HORIZONTAL_RULE_MIN_MASS_PRESENCE_RATIO = 0.03;
const HORIZONTAL_RULE_MAX_BACKGROUND_DELTA = 4;
const HORIZONTAL_RULE_MIN_DIRECTION_COSINE = 0.9;

interface HorizontalRuleProfile {
  centerY: number;
  rowCount: number;
  mass: number;
  peak: number;
  background: [number, number, number];
  foreground: [number, number, number];
  direction: [number, number, number];
}

const measureHorizontalRuleProfile = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  ignoreMask?: Uint8Array,
): HorizontalRuleProfile | undefined => {
  const left = Math.max(0, Math.floor(bbox.x));
  const right = Math.min(width, Math.ceil(bbox.x + bbox.w));
  const top = Math.max(0, Math.floor(bbox.y) - HORIZONTAL_RULE_SEARCH_RADIUS_PX);
  const bottom = Math.min(height, Math.ceil(bbox.y + bbox.h) + HORIZONTAL_RULE_SEARCH_RADIUS_PX);
  if (right <= left || bottom - top < 7) return undefined;
  const rows: {
    y: number;
    mean: [number, number, number];
    luminance: number;
    coverage: number;
    evaluated: number;
  }[] = [];
  for (let y = top; y < bottom; y++) {
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let evaluated = 0;
    // 背景は下で決めるため、ここでは固定の近似しきい値ではなく生の輝度だけ貯める。
    for (let x = left; x < right; x++) {
      const index = y * width + x;
      if (ignoreMask?.[index]) continue;
      const color = colorAt(pixels, index);
      sumR += color[0];
      sumG += color[1];
      sumB += color[2];
      evaluated++;
    }
    if (evaluated < (right - left) * 0.8) continue;
    rows.push({
      y,
      mean: [sumR / evaluated, sumG / evaluated, sumB / evaluated],
      luminance: (sumR + sumG + sumB) / (3 * evaluated),
      coverage: 0,
      evaluated,
    });
  }
  if (rows.length < 7) return undefined;
  const brightest = [...rows].sort((a, b) => b.luminance - a.luminance).slice(0, 3);
  const background: [number, number, number] = [
    brightest.reduce((sum, row) => sum + row.mean[0], 0) / brightest.length,
    brightest.reduce((sum, row) => sum + row.mean[1], 0) / brightest.length,
    brightest.reduce((sum, row) => sum + row.mean[2], 0) / brightest.length,
  ];
  const backgroundLuminance = (background[0] + background[1] + background[2]) / 3;
  const measuredRows = rows.map((row) => {
    let dark = 0;
    for (let x = left; x < right; x++) {
      const index = row.y * width + x;
      if (ignoreMask?.[index]) continue;
      const color = colorAt(pixels, index);
      const luminance = (color[0] + color[1] + color[2]) / 3;
      if (backgroundLuminance - luminance >= 1) dark++;
    }
    return {
      ...row,
      coverage: dark / row.evaluated,
      darkness: Math.max(0, backgroundLuminance - row.luminance),
    };
  });
  const lineRows = measuredRows.filter(
    (row) => row.coverage >= HORIZONTAL_RULE_MIN_ROW_COVERAGE && row.darkness >= 1,
  );
  if (lineRows.length === 0) return undefined;
  type HorizontalRuleRow = (typeof lineRows)[number];
  const groups: HorizontalRuleRow[][] = [];
  for (const row of lineRows) {
    const last = groups[groups.length - 1];
    if (last && row.y === last[last.length - 1].y + 1) last.push(row);
    else groups.push([row]);
  }
  const weighted = (group: HorizontalRuleRow[]) => {
    const mass = group.reduce((sum, row) => sum + row.darkness, 0);
    const centerY =
      group.reduce((sum, row) => sum + row.y * row.darkness, 0) / Math.max(1e-9, mass);
    return { group, mass, centerY, peak: Math.max(...group.map((row) => row.darkness)) };
  };
  const ranked = groups.map(weighted).sort((a, b) => b.mass - a.mass);
  const main = ranked[0];
  if (!main || main.group.length > 3 || main.peak < HORIZONTAL_RULE_MIN_PEAK_DARKNESS) {
    return undefined;
  }
  // 窓内に別の全幅線やカード縁があると、中心差はどの線同士の対応か決まらない。
  // 主な線に比べて無視できない第二グループがある窓では証明しない。
  if (ranked[1] && ranked[1].mass > main.mass * 0.3) return undefined;
  const direction: [number, number, number] = [0, 0, 0];
  for (const row of main.group) {
    direction[0] += Math.max(0, background[0] - row.mean[0]);
    direction[1] += Math.max(0, background[1] - row.mean[1]);
    direction[2] += Math.max(0, background[2] - row.mean[2]);
  }
  const directionLength = Math.hypot(direction[0], direction[1], direction[2]);
  if (directionLength <= 0) return undefined;
  direction[0] /= directionLength;
  direction[1] /= directionLength;
  direction[2] /= directionLength;
  // 線の前後が平坦でなければ、写真やカード面の横縁を区切り線と誤認する。
  // ここでは主な線から 2 行以上離れた行に別の全幅トーン落ち込みが無いことを見る。
  const flatNeighbors = measuredRows.filter(
    (row) => Math.abs(row.y - main.centerY) >= 2 && row.coverage < 0.1 && row.darkness < 1,
  );
  if (flatNeighbors.length < 3) return undefined;
  const foreground: [number, number, number] = [0, 0, 0];
  for (const row of main.group) {
    foreground[0] += row.mean[0] / main.group.length;
    foreground[1] += row.mean[1] / main.group.length;
    foreground[2] += row.mean[2] / main.group.length;
  }
  return {
    centerY: main.centerY,
    rowCount: main.group.length,
    mass: main.mass,
    peak: main.peak,
    background: [background[0], background[1], background[2]],
    foreground,
    direction,
  };
};

const classifyHorizontalRuleCoverage = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  ignoreMask?: Uint8Array,
): SameTokenRasterEvidence | undefined => {
  if (
    bbox.w < width * HORIZONTAL_RULE_MIN_WIDTH_RATIO ||
    bbox.h > HORIZONTAL_RULE_MAX_DIFF_HEIGHT_PX
  ) {
    return undefined;
  }
  const design = measureHorizontalRuleProfile(designPixels, width, height, bbox, ignoreMask);
  const screenshot = measureHorizontalRuleProfile(
    screenshotPixels,
    width,
    height,
    bbox,
    ignoreMask,
  );
  if (!design || !screenshot) return undefined;
  const shift = Math.abs(design.centerY - screenshot.centerY);
  if (shift > HORIZONTAL_RULE_MAX_SHIFT_PX) return undefined;
  const backgroundDelta = maxChannelDelta(design.background, screenshot.background);
  if (backgroundDelta > HORIZONTAL_RULE_MAX_BACKGROUND_DELTA) return undefined;
  const directionCosine =
    design.direction[0] * screenshot.direction[0] +
    design.direction[1] * screenshot.direction[1] +
    design.direction[2] * screenshot.direction[2];
  if (directionCosine < HORIZONTAL_RULE_MIN_DIRECTION_COSINE) return undefined;
  const massPresenceRatio =
    Math.min(design.mass, screenshot.mass) / Math.max(design.mass, screenshot.mass, 1e-9);
  if (massPresenceRatio < HORIZONTAL_RULE_MIN_MASS_PRESENCE_RATIO) return undefined;
  if (design.rowCount !== screenshot.rowCount) {
    const wider = design.rowCount > screenshot.rowCount ? design : screenshot;
    const narrower = design.rowCount > screenshot.rowCount ? screenshot : design;
    // 同じ細線が複数行へ薄く分散した時はピークが大きく落ちる。
    // ピークを保ったまま行数だけ増える実線幅の変更とは分ける。
    if (wider.peak >= narrower.peak * 0.5) return undefined;
  }
  const window = resolveRasterWindow(width, height, bbox, HALO_PX);
  if (!window) return undefined;
  const changedPixelCount = countChangedPixels(
    designPixels,
    screenshotPixels,
    width,
    window,
    ignoreMask,
  );
  if (changedPixelCount === 0) return undefined;
  return {
    classification: "same-token-rasterization",
    changedPixelCount,
    backgroundHex: toHex(design.background.map((value) => Math.round(value))),
    foregroundHex: toHex(design.foreground.map((value) => Math.round(value))),
    inkCoverageDelta: 1 - massPresenceRatio,
    inkLimit: 1 - HORIZONTAL_RULE_MIN_MASS_PRESENCE_RATIO,
    proofHalo: HALO_PX,
    horizontalRule: true,
  };
};

// 細ストローク段は線・グリフの被覆差を扱う段で、ベタ面の色置換を
// 扱う段ではない。縦横とも数px以上ある領域の両側がほぼインクで
// 埋まるなら、それは stroke ではなく fill。低コントラスト側の色名を
// 信用しない緩和だけでは、この形の色相置換を弾けない。
const THIN_STROKE_MAX_FILL_OCCUPANCY = 0.85;
const THIN_STROKE_FILL_MIN_DIMENSION_PX = 4;

const measureInkOccupancy = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  background: readonly number[],
  foreground: readonly number[],
  pixelOffset: PixelOffset | undefined,
  ignoreMask?: Uint8Array,
): number => {
  const left = Math.max(0, Math.floor(bbox.x));
  const top = Math.max(0, Math.floor(bbox.y));
  const right = Math.min(width, Math.ceil(bbox.x + bbox.w));
  const bottom = Math.min(height, Math.ceil(bbox.y + bbox.h));
  let evaluated = 0;
  let ink = 0;
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const index = y * width + x;
      if (ignoreMask?.[index]) continue;
      const sourceIndex = shiftedIndex(pixels, width, x, y, pixelOffset);
      if (sourceIndex < 0 || ignoreMask?.[sourceIndex]) continue;
      evaluated += 1;
      const alpha = blendAlphaAndResidual(
        colorAt(pixels, sourceIndex),
        background,
        foreground,
      ).alpha;
      if (alpha >= THIN_STROKE_FOOT_ALPHA) ink += 1;
    }
  }
  return evaluated === 0 ? 0 : ink / evaluated;
};

const classifyThinStrokeRasterizationAtHalo = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  halo: number,
  shotOffset: PixelOffset,
  ignoreMask?: Uint8Array,
): SameTokenRasterEvidence | undefined => {
  const window = resolveRasterWindow(width, height, bbox, halo);
  if (!window) return undefined;
  const sharedBackground = resolveMatchingBackground(
    designPixels,
    screenshotPixels,
    width,
    window,
    ignoreMask,
    shotOffset,
  );
  const independentBackgrounds =
    sharedBackground === undefined
      ? resolveIndependentBackgrounds(
          designPixels,
          screenshotPixels,
          width,
          window,
          ignoreMask,
          shotOffset,
        )
      : undefined;
  if (sharedBackground === undefined && independentBackgrounds === undefined) return undefined;
  const designBackground = sharedBackground ?? independentBackgrounds?.design;
  const screenshotBackground = sharedBackground ?? independentBackgrounds?.screenshot;
  if (designBackground === undefined || screenshotBackground === undefined) return undefined;
  const designForeground = foregroundExtreme(
    designPixels,
    width,
    window,
    designBackground,
    ignoreMask,
    undefined,
    THIN_STROKE_MIN_FOREGROUND_CONTRAST,
  );
  const screenshotForeground = foregroundExtreme(
    screenshotPixels,
    width,
    window,
    screenshotBackground,
    ignoreMask,
    shotOffset,
    THIN_STROKE_MIN_FOREGROUND_CONTRAST,
  );
  if (!designForeground || !screenshotForeground) return undefined;
  // 片側ずつ独立に bg→fg 軸へ乗るだけでは、色相の違うベタ面置換も
  // 「両側とも自分の軸へ乗る」と通ってしまう。中心線の色族が同じ軸に
  // 見えることを先に固定し、色置換は被覆差の証明へ入れない。ただし
  // 1px 未満の芯では最深画素が背景へ大きく寄り、色相そのものが薄い
  // グレーへ潰れる。彩度の向きまで消えた低コントラスト域だけは色名を
  // 証拠にできないので、後段の足跡・骨格の往復一致へ判定を委ねる。
  const foregroundContrast = Math.min(
    maxChannelDelta(designBackground, designForeground),
    maxChannelDelta(screenshotBackground, screenshotForeground),
  );
  const designChroma = chromaMagnitude(designForeground);
  const screenshotChroma = chromaMagnitude(screenshotForeground);
  const achromaticToChromatic =
    (designChroma < THIN_STROKE_ACHROMATIC_CHROMA &&
      screenshotChroma >= THIN_STROKE_ACHROMATIC_CHROMA) ||
    (screenshotChroma < THIN_STROKE_ACHROMATIC_CHROMA &&
      designChroma >= THIN_STROKE_ACHROMATIC_CHROMA);
  if (achromaticToChromatic) return undefined;
  const hasReliableColorEvidence =
    foregroundContrast >= MIN_FOREGROUND_CONTRAST ||
    Math.min(designChroma, screenshotChroma) >= THIN_STROKE_ACHROMATIC_CHROMA;
  if (
    hasReliableColorEvidence &&
    !colorsShareRasterAxis(designBackground, designForeground, screenshotForeground)
  ) {
    return undefined;
  }
  if (
    !isOnAxisBlendWhenChanged(
      designPixels,
      screenshotPixels,
      width,
      window,
      designBackground,
      screenshotBackground,
      designForeground,
      screenshotForeground,
      ignoreMask,
      shotOffset,
    )
  ) {
    return undefined;
  }
  // インクの質量比ではなく足跡・新規強インクで被覆差を検分する。
  const coverage = measureThinStrokeCoverage(
    designPixels,
    screenshotPixels,
    width,
    window,
    designBackground,
    screenshotBackground,
    designForeground,
    screenshotForeground,
    shotOffset,
    ignoreMask,
  );
  const { designInk, screenshotInk, designFoot, screenshotFoot, newStrongShot, newStrongDesign } =
    coverage;
  if (designFoot < 4 || screenshotFoot < 4) return undefined;
  if (bbox.w >= THIN_STROKE_FILL_MIN_DIMENSION_PX && bbox.h >= THIN_STROKE_FILL_MIN_DIMENSION_PX) {
    const designOccupancy = measureInkOccupancy(
      designPixels,
      width,
      height,
      bbox,
      designBackground,
      designForeground,
      undefined,
      ignoreMask,
    );
    const screenshotOccupancy = measureInkOccupancy(
      screenshotPixels,
      width,
      height,
      bbox,
      screenshotBackground,
      screenshotForeground,
      shotOffset,
      ignoreMask,
    );
    if (Math.min(designOccupancy, screenshotOccupancy) >= THIN_STROKE_MAX_FILL_OCCUPANCY) {
      return undefined;
    }
  }
  const footprintRatio =
    Math.max(designFoot, screenshotFoot) / Math.min(designFoot, screenshotFoot);
  const newStrongRatio = Math.max(newStrongShot / screenshotFoot, newStrongDesign / designFoot);
  const withinCoverageGates =
    footprintRatio <= THIN_STROKE_MAX_FOOTPRINT_RATIO &&
    newStrongRatio <= THIN_STROKE_MAX_NEW_STRONG_RATIO;
  if (!withinCoverageGates) {
    // 足跡比・新規強インク率の集計だけでは、同じ骨格の被覆差と拡幅が
    // 分かれない。中心線が太い側へ載り、かつ強インク差が両方向へ往復する時だけ
    // ラスタライザの被覆差と証明する。ウェイト置換や線幅追加は片側へだけ
    // 強い環を足すのでこの往復が崩れる。
    const reciprocalSkeletonProof =
      coverage.skeletonPixelCount >= THIN_STROKE_MIN_SKELETON_PIXELS &&
      coverage.edgeExchangeBalance >= THIN_STROKE_MIN_EDGE_EXCHANGE_BALANCE &&
      coverage.skeletonInsideContainment >= THIN_STROKE_MIN_SKELETON_INSIDE &&
      coverage.skeletonNearContainment >= THIN_STROKE_MIN_SKELETON_NEAR;
    if (!reciprocalSkeletonProof) return undefined;
  }
  const changedPixelCount = countChangedPixels(
    designPixels,
    screenshotPixels,
    width,
    window,
    ignoreMask,
    shotOffset,
  );
  if (changedPixelCount === 0) return undefined;
  const inkDelta = Math.abs(designInk - screenshotInk) / Math.max(designInk, screenshotInk, 1e-9);
  if (!Number.isFinite(inkDelta)) return undefined;
  const contentOffset = estimateContentOffset(
    designPixels,
    screenshotPixels,
    width,
    window,
    designBackground,
    designForeground,
    screenshotForeground,
    ignoreMask,
    screenshotBackground,
  );
  const provenMeaningfulOffset =
    contentOffset !== undefined &&
    !contentOffset.ambiguous &&
    !contentOffset.periodicityUnchecked &&
    contentOffset.peak >= THIN_STROKE_MIN_CONTENT_OFFSET_PEAK &&
    Math.max(Math.abs(contentOffset.dx), Math.abs(contentOffset.dy)) >=
      THIN_STROKE_MAX_PROVEN_CONTENT_OFFSET;
  if (provenMeaningfulOffset) {
    return undefined;
  }
  // 集計が許容幅へ入っていても、相手側に支持の無い連結成分が1割を越えるなら
  // 被覆差ではなく要素の欠落/追加である。3本→2本の stem 欠落は足跡比 1.5・
  // 新規強インク率 0.33 と通常の緩和域へ入るため、この成分単位の検分が要る。
  // 有意な移動が証明できた窓は前段で既に弾くため、ここへ来るのは静止した
  // 欠落/追加だけである。移動自体をラスタライザ差として証明する契約ではない。
  // 低コントラストでも、8画素以上へ連なる成分が相手側インクから 1.5px を
  // 超えて孤立するなら被覆差ではなく要素の欠落/追加である。8画素未満の
  // AA 断片は成分判定から外し、±1px の被覆ずれは支持ありと見るため、
  // 薄い芯そのものの揺らぎではなく実体の無い成分だけを弾ける。
  if (coverage.unsupportedComponentRatio >= THIN_STROKE_MAX_UNSUPPORTED_COMPONENT_RATIO) {
    return undefined;
  }
  return {
    classification: "same-token-rasterization",
    changedPixelCount,
    backgroundHex: toHex(designBackground),
    ...(maxChannelDelta(designBackground, screenshotBackground) > 0
      ? { screenshotBackgroundHex: toHex(screenshotBackground) }
      : {}),
    foregroundHex: toHex(designForeground),
    inkCoverageDelta: Math.min(1, inkDelta),
    inkLimit: THIN_STROKE_INK_LIMIT,
    proofHalo: halo,
    ...(contentOffset ? { contentOffset } : {}),
    thinStroke: {
      footprintRatio,
      newStrongRatio,
      edgeExchangeBalance: coverage.edgeExchangeBalance,
      skeletonInsideContainment: coverage.skeletonInsideContainment,
      skeletonNearContainment: coverage.skeletonNearContainment,
      skeletonOverlap: coverage.skeletonOverlap,
      skeletonPixelCount: coverage.skeletonPixelCount,
      shotOffsetDx: shotOffset.dx,
      shotOffsetDy: shotOffset.dy,
    },
  };
};

// 平行移動を除いたトポロジ判定を許す探索幅。ラスタライザ差や座標丸めで
// 要素全体が ±数px ずれるだけなら形状は同一とみなす。
const SAME_TOKEN_TOPOLOGY_SHIFT_PX = 3;

const resolveEffectiveSameTokenShape = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  topologyShape: number,
  ignoreMask?: Uint8Array,
): number | undefined => {
  if (topologyShape <= MAX_TOPOLOGY_SHAPE) return topologyShape;
  // 生のトポロジが門を割るときは、平行移動を除いた形状差で再判定する。
  // 評価窓は最大 halo。小窓だと移動したストロークの輪郭点が窓縁で切れて
  // 形状差が実体より大きく出るため、最も文脈を含む窓で一度だけ試す。
  const tolerantWindow = resolveRasterWindow(
    width,
    height,
    bbox,
    SAME_TOKEN_HALO_CANDIDATES[SAME_TOKEN_HALO_CANDIDATES.length - 1],
  );
  if (tolerantWindow === undefined) return undefined;
  return computeShiftTolerantHausdorff(
    designPixels,
    screenshotPixels,
    width,
    height,
    {
      x: tolerantWindow.left,
      y: tolerantWindow.top,
      w: tolerantWindow.right - tolerantWindow.left,
      h: tolerantWindow.bottom - tolerantWindow.top,
    },
    ignoreMask,
    SAME_TOKEN_TOPOLOGY_SHIFT_PX,
  );
};

// same-token 証明と同じ候補窓を同じ順でだけ検分する。広い窓まで無条件に
// 走査すると、実際には採用されない周辺画素の幅差で正規のラスタライザ差まで
// 置換扱いになる。builder は edge-straddle 救済を止めるためにこの結果を使う。
export const detectFontWeightSubstitution = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  topologyShape: number,
  ignoreMask?: Uint8Array,
): boolean => {
  const effectiveShape = resolveEffectiveSameTokenShape(
    designPixels,
    screenshotPixels,
    width,
    height,
    bbox,
    topologyShape,
    ignoreMask,
  );
  if (effectiveShape === undefined) return false;
  if (effectiveShape <= MAX_TOPOLOGY_SHAPE) {
    for (const halo of SAME_TOKEN_HALO_CANDIDATES) {
      const proof = classifySameTokenRasterizationAtHalo(
        designPixels,
        screenshotPixels,
        width,
        height,
        bbox,
        halo,
        effectiveShape,
        ignoreMask,
      );
      if (!proof) continue;
      return detectFontWeightSubstitutionAtHalo(
        designPixels,
        screenshotPixels,
        width,
        height,
        bbox,
        halo,
        proof.evidence.inkCoverageDelta,
        ignoreMask,
        undefined,
        proof,
      );
    }
  }
  // strict 段のインク上限で先に弾かれる weight 置換は、細ストローク緩和段の
  // 足跡条件に入る。公開 detector も builder と同じく、その証明経路で使う
  // shotOffset 込みで検分しないと edge-straddle 救済を止め損なう。
  if (effectiveShape <= THIN_STROKE_TOPOLOGY_SHAPE) {
    for (const shotOffset of THIN_STROKE_OFFSETS) {
      for (const halo of SAME_TOKEN_HALO_CANDIDATES) {
        const evidence = classifyThinStrokeRasterizationAtHalo(
          designPixels,
          screenshotPixels,
          width,
          height,
          bbox,
          halo,
          shotOffset,
          ignoreMask,
        );
        if (!evidence) continue;
        return detectFontWeightSubstitutionAtHalo(
          designPixels,
          screenshotPixels,
          width,
          height,
          bbox,
          halo,
          evidence.inkCoverageDelta,
          ignoreMask,
          shotOffset,
        );
      }
    }
  }
  return false;
};

export interface SameTokenRasterizationDetailedResult {
  fontWeightSubstitution: boolean;
  evidence?: SameTokenRasterEvidence;
}

export const classifySameTokenRasterizationDetailed = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  topologyShape: number,
  ignoreMask?: Uint8Array,
  // 細ストローク緩和段は rasterizationTolerance 指定時だけ走らせる。
  // 証明そのものは常に診断 issue を出す設計のため、tolerance 未指定の
  // 既定比較で緩和段まで動くと「証明は立つが救済しない」issue だけが
  // 増えて既定の合否契約を変えてしまう。
  allowThinStroke?: boolean,
): SameTokenRasterizationDetailedResult => {
  let effectiveShape = topologyShape;
  if (topologyShape > MAX_TOPOLOGY_SHAPE) {
    // 生のトポロジが門を割るときは、平行移動を除いた形状差で再判定する。
    // 評価窓は最大 halo。小窓だと移動したストロークの輪郭点が窓縁で切れて
    // 形状差が実体より大きく出るため、最も文脈を含む窓で一度だけ試す。
    const tolerantWindow = resolveRasterWindow(
      width,
      height,
      bbox,
      SAME_TOKEN_HALO_CANDIDATES[SAME_TOKEN_HALO_CANDIDATES.length - 1],
    );
    if (tolerantWindow === undefined) return { fontWeightSubstitution: false };
    effectiveShape = computeShiftTolerantHausdorff(
      designPixels,
      screenshotPixels,
      width,
      height,
      {
        x: tolerantWindow.left,
        y: tolerantWindow.top,
        w: tolerantWindow.right - tolerantWindow.left,
        h: tolerantWindow.bottom - tolerantWindow.top,
      },
      ignoreMask,
      SAME_TOKEN_TOPOLOGY_SHIFT_PX,
    );
  }
  if (effectiveShape <= MAX_TOPOLOGY_SHAPE) {
    for (const halo of SAME_TOKEN_HALO_CANDIDATES) {
      const proof = classifySameTokenRasterizationAtHalo(
        designPixels,
        screenshotPixels,
        width,
        height,
        bbox,
        halo,
        effectiveShape,
        ignoreMask,
      );
      if (proof) {
        // weight 置換は strict 段の緩和インク上限にちょうど乗る。証明を
        // 取り消すだけでなく即座に終えるのは、後段の細ストローク緩和が
        // 同じ差分を足跡比で拾い直して救済してしまうのを防ぐため。
        if (
          detectFontWeightSubstitutionAtHalo(
            designPixels,
            screenshotPixels,
            width,
            height,
            bbox,
            halo,
            proof.evidence.inkCoverageDelta,
            ignoreMask,
            undefined,
            proof,
          )
        ) {
          return { fontWeightSubstitution: true };
        }
        return { fontWeightSubstitution: false, evidence: proof.evidence };
      }
    }
  }
  // 厳格段が通らなかった窓について、細ストローク緩和段を試す。
  // 緩和段は 1px 未満ストロークの AA 被覆差と ±1px ドリフトだけを拾う
  // 経路で、fg極値差・インク質量比の代わりに共通軸・足跡・新規強インクで
  // 検分する。トポロジが壊れている差 (欠落・別物) はここでも弾く。
  if (allowThinStroke === true) {
    for (const shotOffset of THIN_STROKE_OFFSETS) {
      for (const halo of SAME_TOKEN_HALO_CANDIDATES) {
        const evidence = classifyThinStrokeRasterizationAtHalo(
          designPixels,
          screenshotPixels,
          width,
          height,
          bbox,
          halo,
          shotOffset,
          ignoreMask,
        );
        if (!evidence) continue;
        // 独立した detector は細ストローク段へ入る前に topology gate を
        // 掛ける。gate の内側では classifier も最初の証明を採用するため、
        // 中心線幅の検分結果だけを従来どおり先に返す。
        if (effectiveShape <= THIN_STROKE_TOPOLOGY_SHAPE) {
          if (
            detectFontWeightSubstitutionAtHalo(
              designPixels,
              screenshotPixels,
              width,
              height,
              bbox,
              halo,
              evidence.inkCoverageDelta,
              ignoreMask,
              shotOffset,
            )
          ) {
            return { fontWeightSubstitution: true };
          }
          return { fontWeightSubstitution: false, evidence };
        }
        // 小窓の Hausdorff は差分片だけでは壊れやすく、同一グリフでも門を越える。
        // その場合は中心線と縁往復がそろう証明だけをトポロジの代わりに使う。
        // 骨格が乗らない欠落・別グリフを、この経路で拾い直さないための条件。
        if (!hasReciprocalSkeletonProof(evidence)) {
          continue;
        }
        return { fontWeightSubstitution: false, evidence };
      }
    }
  }
  if (allowThinStroke === true && effectiveShape <= THIN_STROKE_TOPOLOGY_SHAPE) {
    for (const halo of SAME_TOKEN_HALO_CANDIDATES) {
      const evidence = classifyMultiTokenRasterizationAtHalo(
        designPixels,
        screenshotPixels,
        width,
        height,
        bbox,
        halo,
        ignoreMask,
      );
      if (evidence) return { fontWeightSubstitution: false, evidence };
    }
    const horizontalRule = classifyHorizontalRuleCoverage(
      designPixels,
      screenshotPixels,
      width,
      height,
      bbox,
      ignoreMask,
    );
    if (horizontalRule) return { fontWeightSubstitution: false, evidence: horizontalRule };
  }
  // 大きく動いた成分は未補正 Hausdorff で細ストロークの上限を越える。
  // 成分証明自体が平行移動後の往復 containment を見るため、入口の
  // 静止トポロジで弾かず、ここで独立に試す。
  if (allowThinStroke === true) {
    const shapeComponent = classifyShapeComponentRasterization(
      designPixels,
      screenshotPixels,
      width,
      height,
      bbox,
      ignoreMask,
    );
    if (shapeComponent) return { fontWeightSubstitution: false, evidence: shapeComponent };
  }
  return { fontWeightSubstitution: false };
};

export const classifySameTokenRasterization = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  topologyShape: number,
  ignoreMask?: Uint8Array,
  allowThinStroke?: boolean,
): SameTokenRasterEvidence | undefined =>
  classifySameTokenRasterizationDetailed(
    designPixels,
    screenshotPixels,
    width,
    height,
    bbox,
    topologyShape,
    ignoreMask,
    allowThinStroke,
  ).evidence;
