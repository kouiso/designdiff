import { computeShiftTolerantHausdorff } from "./hausdorff.js";
import { selfNccPlane } from "./self-ncc-plane.js";

import type { DiffBoundingBox } from "../type.js";

export interface GlyphEdgeRasterEvidence {
  classification: "glyph-edge-rasterization";
  changedPixelCount: number;
  sharedCorePixelCount: number;
  backgroundHex: string;
  foregroundHex: string;
}

const HALO_PX = 2;
const CHANNEL_TOLERANCE = 1;
// 背景色の一致判定だけは±4chまで許す。前景のピクセル一致とブレンド
//      検証は CHANNEL_TOLERANCE=1 のまま厳格に行う。実際の色トークン違いは
//      Δ5以上で発生するが、同トークンのグラデーションは端点スパンや補間
//      実装の差で同じ場所が±3-4chずれることがある (white→#EFF8F2 系)。
const BACKGROUND_CHANNEL_TOLERANCE = 4;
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
const binKey = (color: readonly number[]): string =>
  `${Math.floor(color[0] / BACKGROUND_BIN)},${Math.floor(
    color[1] / BACKGROUND_BIN,
  )},${Math.floor(color[2] / BACKGROUND_BIN)}`;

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
): { color: [number, number, number]; coverage: number } | undefined => {
  const counts = new Map<string, { sum: [number, number, number]; count: number }>();
  let sampleCount = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      if (borderOnly && x !== left && x !== right - 1 && y !== top && y !== bottom - 1) continue;
      const pixelIndex = y * width + x;
      if (ignoreMask?.[pixelIndex]) continue;
      const sourceIndex = shiftedIndex(pixels, width, x, y, pixelOffset);
      if (sourceIndex < 0) continue;
      const color = colorAt(pixels, sourceIndex);
      const key = binKey(color);
      const current = counts.get(key);
      counts.set(key, {
        sum: current
          ? [current.sum[0] + color[0], current.sum[1] + color[1], current.sum[2] + color[2]]
          : [color[0], color[1], color[2]],
        count: (current?.count ?? 0) + 1,
      });
      sampleCount++;
    }
  }
  if (sampleCount === 0) return undefined;
  const dominant = [...counts.values()].sort((a, b) => b.count - a.count)[0];
  return {
    color: [
      Math.round(dominant.sum[0] / dominant.count),
      Math.round(dominant.sum[1] / dominant.count),
      Math.round(dominant.sum[2] / dominant.count),
    ],
    coverage: dominant.count / sampleCount,
  };
};

export const blendAlphaAndResidual = (
  color: readonly number[],
  background: readonly number[],
  foreground: readonly number[],
): { alpha: number; residual: number } => {
  const axis = [
    foreground[0] - background[0],
    foreground[1] - background[1],
    foreground[2] - background[2],
  ];
  const denominator = axis[0] ** 2 + axis[1] ** 2 + axis[2] ** 2;
  const relative = [color[0] - background[0], color[1] - background[1], color[2] - background[2]];
  const alpha =
    denominator === 0
      ? 0
      : (relative[0] * axis[0] + relative[1] * axis[1] + relative[2] * axis[2]) / denominator;
  const projected = [
    background[0] + alpha * axis[0],
    background[1] + alpha * axis[1],
    background[2] + alpha * axis[2],
  ];
  return { alpha, residual: Math.sqrt(squaredDistance(color, projected)) };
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
    return maxChannelDelta(design.color, screenshot.color) <= BACKGROUND_CHANNEL_TOLERANCE
      ? design.color
      : undefined;
  };
  const designRing = dominantColor(designPixels, ...args, true, ignoreMask);
  const screenshotRing = dominantColor(screenshotPixels, ...args, true, ignoreMask, shotOffset);
  const designWindow = dominantColor(designPixels, ...args, false, ignoreMask);
  const screenshotWindow = dominantColor(screenshotPixels, ...args, false, ignoreMask, shotOffset);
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
  return crossMatch(designWindow, screenshotWindow, MIN_FULLWINDOW_BACKGROUND_COVERAGE);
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
  foregroundHex: string;
  inkCoverageDelta: number;
  // 証明に使ったインク量差の上限。トポロジ強一致の窓では緩和閾値になるので
  // 発行する診断の threshold にはこの値を使う。
  inkLimit: number;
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
    // 証明が成立した撮影側サンプルオフセット。0 なら同一位置の被覆差のみ。
    shotOffsetDx: number;
    shotOffsetDy: number;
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
//      推定が失敗しやすい。12px までは隣接要素の誤取込を許容範囲内と
//      みなし、それ以上は行間の別要素を吸い込むため広げない。
const SAME_TOKEN_HALO_CANDIDATES = [HALO_PX, 4, 6, 8, 12] as const;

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
): number[] | undefined => {
  const top: { score: number; color: number[] }[] = [];
  for (let y = window.top; y < window.bottom; y++) {
    for (let x = window.left; x < window.right; x++) {
      const index = y * width + x;
      if (ignoreMask?.[index]) continue;
      const sourceIndex = shiftedIndex(pixels, width, x, y, pixelOffset);
      if (sourceIndex < 0) continue;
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
  if (!deepest || deepest.score < MIN_FOREGROUND_CONTRAST) return undefined;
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
      if (sourceIndex < 0) continue;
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
      if (sourceIndex < 0) continue;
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
        background,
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
      if (sourceIndex < 0) continue;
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
export const measureStrokeWeightProfile = (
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
      if (sourceIndex < 0) continue;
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

// strict / thin-stroke の証明が成立しそうな窓だけへ適用する。証明と独立に
// 全窓で発火させると、テキストでない線幅差まで same-token 判定を止めてしまう。
export const detectFontWeightSubstitutionAtHalo = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  halo: number,
  inkDelta: number,
  ignoreMask?: Uint8Array,
  shotOffset?: PixelOffset,
): boolean => {
  if (!Number.isFinite(inkDelta) || inkDelta < FONT_WEIGHT_MIN_INK_COVERAGE_DELTA) return false;
  const window = resolveRasterWindow(width, height, bbox, halo);
  if (!window) return false;
  const background = resolveMatchingBackground(
    designPixels,
    screenshotPixels,
    width,
    window,
    ignoreMask,
    shotOffset,
  );
  if (!background) return false;
  const designForeground = foregroundExtreme(designPixels, width, window, background, ignoreMask);
  const screenshotForeground = foregroundExtreme(
    screenshotPixels,
    width,
    window,
    background,
    ignoreMask,
    shotOffset,
  );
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
// TEMP-PROBE: ゲート死因の計装。probe 専用でコミットしない。
export const probeEvents: string[] = [];
const probeAt = (tag: string, bbox: DiffBoundingBox, extra = "") => {
  probeEvents.push(`${tag} @${bbox.x},${bbox.y} ${bbox.w}x${bbox.h}${extra ? ` ${extra}` : ""}`);
};

const classifySameTokenRasterizationAtHalo = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  halo: number,
  effectiveShape: number,
  ignoreMask?: Uint8Array,
): SameTokenRasterEvidence | undefined => {
  const window = resolveRasterWindow(width, height, bbox, halo);
  if (!window) {
    probeAt("strict/window-null", bbox, `halo=${halo}`);
    return undefined;
  }
  const background = resolveMatchingBackground(
    designPixels,
    screenshotPixels,
    width,
    window,
    ignoreMask,
  );
  if (!background) {
    probeAt("strict/bg-null", bbox, `halo=${halo}`);
    return undefined;
  }
  const designForeground = foregroundExtreme(designPixels, width, window, background, ignoreMask);
  const screenshotForeground = foregroundExtreme(
    screenshotPixels,
    width,
    window,
    background,
    ignoreMask,
  );
  if (!designForeground || !screenshotForeground) {
    probeAt("strict/fg-null", bbox, `halo=${halo}`);
    return undefined;
  }
  if (maxChannelDelta(designForeground, screenshotForeground) > FOREGROUND_TOKEN_TOLERANCE) {
    probeAt("strict/fg-token", bbox, `halo=${halo}`);
    return undefined;
  }
  if (
    !isOnAxisBlend(designPixels, width, window, background, designForeground, ignoreMask) ||
    !isOnAxisBlend(screenshotPixels, width, window, background, screenshotForeground, ignoreMask)
  ) {
    probeAt("strict/off-axis", bbox, `halo=${halo}`);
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
  if (!Number.isFinite(inkDelta) || inkDelta > inkLimit) {
    probeAt("strict/ink", bbox, `halo=${halo} ink=${inkDelta.toFixed(3)} limit=${inkLimit}`);
    return undefined;
  }

  const changedPixelCount = countChangedPixels(
    designPixels,
    screenshotPixels,
    width,
    window,
    ignoreMask,
  );
  if (changedPixelCount === 0) {
    probeAt("strict/no-change", bbox, `halo=${halo}`);
    return undefined;
  }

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
    classification: "same-token-rasterization",
    changedPixelCount,
    backgroundHex: toHex(background),
    foregroundHex: toHex(designForeground),
    inkCoverageDelta: inkDelta,
    inkLimit,
    ...(contentOffset ? { contentOffset } : {}),
  };
};

// ── 細ストローク緩和段 (designdiff#243) ──────────────────────────────────
// 厳格段が弾く実測ケースの分解:
//  - 最深3画素の fg 差が 24 を超える: 1px 未満ストロークの AA は最深画素まで
//    トークン色に届かず、同一ストロークでも極値が 25-80ch ずれる。
//  - インク質量比が 0.35 を超える: 1-2px のストロークでは被覆差 1px が質量比で
//    数倍に現れ、同一ストロークでも inkDelta が 0.9 まで出る。
//  - ±3px トポロジが 0.25 を超える: 別フォントの細グリフは輪郭自体がずれる。
// その代わりの拘束: 両側の全画素が共通 bg→fg 軸上にある (色相ズレ=別トークン
// はここで弾く) こと、足跡 (alpha>=0.10 の画素数) の比が 2.2 倍以下であること、
// 片側の強インク (alpha>=0.6) が他側の無インク位置 (alpha<0.15) に現れる率が
// 38% 以下であること。太さ変更 (linewidth) は周縁へ高 alpha の環を足すため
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
// WHY(#376): 1px 未満ストロークでは足跡数比・新規強インク比が AA 量子化ノイズと
// 太字化の実差分を分けられない（実測 correct 0.43-0.53 vs 閾値 0.38・ノイズ幅の内側）。
// 足跡の「数」は ±1px ドリフトで正解側でも爆発するが「幅」（質量/周長）は安定で、
// fixture 計測で correct med 1.24 max 1.93・linewidth med 2.45-3.65 と分かれる。
// 幅比が小さい窓は同一幅の positive proof として被覆ゲートの落ちを救済する。
const THIN_STROKE_WIDTH_PROOF_RATIO = 2.0;
// 幅証明と連立させる位置包含率の下限。ラスタライズ揺らぎの正解窓は
// 足跡位置がほぼ一致するため 1 に近く、欠落・線幅差・ずれは大きく落ちる。
const THIN_STROKE_CONTAINMENT_PROOF = 0.85;
// 緩和段のトポロジ上限。別フォントの細グリフは shift-tolerant Hausdorff で
// 0.4 前後まで出る。グリフ欠落・要素欠落は 0.5 超の空隙を作るのでここで切る。
const THIN_STROKE_TOPOLOGY_SHAPE = 0.5;
// 緩和段でもインク質量差を診断として残すために inkLimit として出す値。
// 質量比は拘束に使わない (足跡ゲートが代理) が、発行する issue の threshold
// 欄には「緩和段である」ことが分かる値を入れる。
const THIN_STROKE_INK_LIMIT = 1;

interface ThinStrokeCoverage {
  designInk: number;
  screenshotInk: number;
  designFoot: number;
  screenshotFoot: number;
  newStrongShot: number;
  newStrongDesign: number;
  bothFoot: number;
}

// WHY(#376): インク重心色。高 alpha 画素の加重平均色を返す。
// 1px 未満ストロークでは最深画素がトークン色に届かず、極値同士の軸残差は
// 常に閾値を超えて測定不能になる。AA で薄まる画素は bg→fg 軸の「上」を
// 薄まるので重心は軸の近くに残り、色相の違う別トークンだけが軸から外れる。
const inkCentroidColor = (
  pixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  background: readonly number[],
  foreground: readonly number[],
  ignoreMask?: Uint8Array,
  pixelOffset?: PixelOffset,
): readonly number[] | undefined => {
  let weightSum = 0;
  let r = 0;
  let g = 0;
  let b = 0;
  for (let y = window.top; y < window.bottom; y++) {
    for (let x = window.left; x < window.right; x++) {
      const index = y * width + x;
      if (ignoreMask?.[index]) continue;
      const sourceIndex = shiftedIndex(pixels, width, x, y, pixelOffset);
      if (sourceIndex < 0) continue;
      const color = colorAt(pixels, sourceIndex);
      const alpha = Math.min(
        1,
        Math.max(0, blendAlphaAndResidual(color, background, foreground).alpha),
      );
      if (alpha < 0.05) continue;
      weightSum += alpha;
      r += color[0] * alpha;
      g += color[1] * alpha;
      b += color[2] * alpha;
    }
  }
  if (weightSum < 1) return undefined;
  return [r / weightSum, g / weightSum, b / weightSum];
};

// 被覆差検分のための窓内計数。design 側は素直に走査し、screenshot 側は
// shotOffset だけずらした位置を読むことで ±1px ドリフトと被覆差が
// 同居する実測を一度の走査で検分する。
const measureThinStrokeCoverage = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  window: RasterWindow,
  background: readonly number[],
  designForeground: readonly number[],
  screenshotForeground: readonly number[],
  shotOffset: PixelOffset,
  ignoreMask?: Uint8Array,
): ThinStrokeCoverage => {
  let designInk = 0;
  let screenshotInk = 0;
  let designFoot = 0;
  let screenshotFoot = 0;
  let newStrongShot = 0;
  let newStrongDesign = 0;
  let bothFoot = 0;
  for (let y = window.top; y < window.bottom; y++) {
    for (let x = window.left; x < window.right; x++) {
      const index = y * width + x;
      if (ignoreMask?.[index]) continue;
      const sourceIndex = shiftedIndex(screenshotPixels, width, x, y, shotOffset);
      if (sourceIndex < 0) continue;
      const d = Math.min(
        1,
        Math.max(
          0,
          blendAlphaAndResidual(colorAt(designPixels, index), background, designForeground).alpha,
        ),
      );
      const s = Math.min(
        1,
        Math.max(
          0,
          blendAlphaAndResidual(
            colorAt(screenshotPixels, sourceIndex),
            background,
            screenshotForeground,
          ).alpha,
        ),
      );
      designInk += d;
      screenshotInk += s;
      if (d >= THIN_STROKE_FOOT_ALPHA) designFoot++;
      if (s >= THIN_STROKE_FOOT_ALPHA) screenshotFoot++;
      if (d >= THIN_STROKE_FOOT_ALPHA && s >= THIN_STROKE_FOOT_ALPHA) bothFoot++;
      if (s >= THIN_STROKE_STRONG_ALPHA && d < THIN_STROKE_EMPTY_ALPHA) newStrongShot++;
      if (d >= THIN_STROKE_STRONG_ALPHA && s < THIN_STROKE_EMPTY_ALPHA) newStrongDesign++;
    }
  }
  return {
    designInk,
    screenshotInk,
    designFoot,
    screenshotFoot,
    newStrongShot,
    newStrongDesign,
    bothFoot,
  };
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
  if (!window) {
    probeAt("thin/window-null", bbox, `halo=${halo} off=${shotOffset.dx},${shotOffset.dy}`);
    return undefined;
  }
  const background = resolveMatchingBackground(
    designPixels,
    screenshotPixels,
    width,
    window,
    ignoreMask,
    shotOffset,
  );
  if (!background) {
    probeAt("thin/bg-null", bbox, `halo=${halo} off=${shotOffset.dx},${shotOffset.dy}`);
    return undefined;
  }
  const designForeground = foregroundExtreme(designPixels, width, window, background, ignoreMask);
  const screenshotForeground = foregroundExtreme(
    screenshotPixels,
    width,
    window,
    background,
    ignoreMask,
    shotOffset,
  );
  if (!designForeground || !screenshotForeground) {
    probeAt("thin/fg-null", bbox, `halo=${halo} off=${shotOffset.dx},${shotOffset.dy}`);
    return undefined;
  }
  // 前景トークンは最深値の画素差ではなく「互いが共通 bg→fg 軸上にあるか」で
  // 見る。1px 未満ストロークでは最深画素が真のトークン色に届かないため、
  // 同一トークンでも極値の差が fg 閾値 (24) を超えて誤 FAIL になる。
  // 色相が違う別トークンは相手側軸から外れるためここで弾ける。
  // WHY(#376): 極値の相互軸残差は 1px 未満ストロークで測定不能（極値がトークン色に
  // 届かず常に閾値超過・thin 段の全窓を殺していた実測あり）。重心色で検分し直す。
  // 計測不能な時はこの門を適用しない — 適用しても誤殺にしかならず、
  // 色相変化の検出は厚いストロークでは strict 段が担う。
  const designCentroid = inkCentroidColor(
    designPixels,
    width,
    window,
    background,
    designForeground,
    ignoreMask,
  );
  const screenshotCentroid = inkCentroidColor(
    screenshotPixels,
    width,
    window,
    background,
    screenshotForeground,
    ignoreMask,
    shotOffset,
  );
  if (designCentroid && screenshotCentroid) {
    const crossResidual = Math.max(
      blendAlphaAndResidual(screenshotCentroid, background, designForeground).residual,
      blendAlphaAndResidual(designCentroid, background, screenshotForeground).residual,
    );
    if (crossResidual > RASTER_BLEND_RESIDUAL) {
      probeAt(
        "thin/cross-axis",
        bbox,
        `halo=${halo} off=${shotOffset.dx},${shotOffset.dy} centroidResidual=${crossResidual.toFixed(1)}`,
      );
      return undefined;
    }
  }
  if (
    !isOnAxisBlend(designPixels, width, window, background, designForeground, ignoreMask) ||
    !isOnAxisBlend(
      screenshotPixels,
      width,
      window,
      background,
      screenshotForeground,
      ignoreMask,
      shotOffset,
    )
  ) {
    probeAt("thin/off-axis", bbox, `halo=${halo} off=${shotOffset.dx},${shotOffset.dy}`);
    return undefined;
  }
  // インクの質量比ではなく足跡・新規強インクで被覆差を検分する。
  const coverage = measureThinStrokeCoverage(
    designPixels,
    screenshotPixels,
    width,
    window,
    background,
    designForeground,
    screenshotForeground,
    shotOffset,
    ignoreMask,
  );
  const {
    designInk,
    screenshotInk,
    designFoot,
    screenshotFoot,
    newStrongShot,
    newStrongDesign,
    bothFoot,
  } = coverage;
  if (designFoot < 4 || screenshotFoot < 4) {
    probeAt(
      "thin/foot-lt4",
      bbox,
      `halo=${halo} off=${shotOffset.dx},${shotOffset.dy} dFoot=${designFoot} sFoot=${screenshotFoot}`,
    );
    return undefined;
  }
  const footprintRatio =
    Math.max(designFoot, screenshotFoot) / Math.min(designFoot, screenshotFoot);
  const newStrongRatio = Math.max(newStrongShot / screenshotFoot, newStrongDesign / designFoot);
  const coverageRejected =
    footprintRatio > THIN_STROKE_MAX_FOOTPRINT_RATIO ||
    newStrongRatio > THIN_STROKE_MAX_NEW_STRONG_RATIO;
  if (coverageRejected) {
    // WHY(#376): 被覆ゲートの落ちが AA ノイズ由来か太字化由来かを幅で検分する。
    // 両側とも同じ窓・bg・fg で幅を推り、比が小さければインク量の差は
    // 同一幅のラスタライズ揺らぎと証明できるので救済する。太字化は幅比が
    // 大きいまま残り、ここで落ちる。計測不能（足跡不足・稜線なし）の時は
    // 救済せず従来どおり落とす。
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
    const widthRatio =
      designProfile && screenshotProfile
        ? Math.max(designProfile.footprintWidth, screenshotProfile.footprintWidth) /
          Math.max(1e-9, Math.min(designProfile.footprintWidth, screenshotProfile.footprintWidth))
        : undefined;
    // WHY(#376): 幅比だけの証明は位置を見ないため、探索幅を超えたドリフトや
    //      グリフ欠落まで救済してしまう（ガード試験 3 件の落下で実測）。
    //      同一内容のラスタライズ揺らぎはインクの「位置」を動かさないので、
    //      採取した shotOffset で両側の足跡が互いに含まれる事（位置を尊重する
    //      包含率）を幅比と連立させる。欠落・線幅の環・ずれは包含率が落ちて残る。
    const containment = Math.min(
      bothFoot / Math.max(1, designFoot),
      bothFoot / Math.max(1, screenshotFoot),
    );
    if (
      widthRatio === undefined ||
      widthRatio > THIN_STROKE_WIDTH_PROOF_RATIO ||
      containment < THIN_STROKE_CONTAINMENT_PROOF
    ) {
      probeAt(
        footprintRatio > THIN_STROKE_MAX_FOOTPRINT_RATIO
          ? "thin/footprint-ratio"
          : "thin/newstrong",
        bbox,
        `halo=${halo} off=${shotOffset.dx},${shotOffset.dy} fp=${footprintRatio.toFixed(2)} ns=${newStrongRatio.toFixed(2)} wr=${widthRatio === undefined ? "unmeasured" : widthRatio.toFixed(2)}`,
      );
      return undefined;
    }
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
    background,
    designForeground,
    screenshotForeground,
    ignoreMask,
  );
  return {
    classification: "same-token-rasterization",
    changedPixelCount,
    backgroundHex: toHex(background),
    foregroundHex: toHex(designForeground),
    inkCoverageDelta: Math.min(1, inkDelta),
    inkLimit: THIN_STROKE_INK_LIMIT,
    ...(contentOffset ? { contentOffset } : {}),
    thinStroke: {
      footprintRatio,
      newStrongRatio,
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
      const evidence = classifySameTokenRasterizationAtHalo(
        designPixels,
        screenshotPixels,
        width,
        height,
        bbox,
        halo,
        effectiveShape,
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

export const classifySameTokenRasterization = (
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
): SameTokenRasterEvidence | undefined => {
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
    if (tolerantWindow === undefined) return undefined;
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
      const evidence = classifySameTokenRasterizationAtHalo(
        designPixels,
        screenshotPixels,
        width,
        height,
        bbox,
        halo,
        effectiveShape,
        ignoreMask,
      );
      if (evidence) {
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
            evidence.inkCoverageDelta,
            ignoreMask,
          )
        ) {
          return undefined;
        }
        return evidence;
      }
    }
  }
  // 厳格段が通らなかった窓について、細ストローク緩和段を試す。
  // 緩和段は 1px 未満ストロークの AA 被覆差と ±1px ドリフトだけを拾う
  // 経路で、fg極値差・インク質量比の代わりに共通軸・足跡・新規強インクで
  // 検分する。トポロジが壊れている差 (欠落・別物) はここでも弾く。
  if (allowThinStroke === true && effectiveShape <= THIN_STROKE_TOPOLOGY_SHAPE) {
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
        // strict 段のインク上限で先に弾かれる置換でも、細ストロークの
        // 足跡比だけなら証明が立つ。中心線幅まで検分して置換なら救済しない。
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
          return undefined;
        }
        return evidence;
      }
    }
  }
  return undefined;
};
