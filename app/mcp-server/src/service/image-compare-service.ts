/**
 * Image Comparison Service for MCP Server
 * Uses sharp for image processing, pixelmatch for diff detection
 * Node.js native (no Canvas API)
 */

import { createHash } from "node:crypto";

import sharp, { type Sharp } from "sharp";

import {
  ALIGNMENT_PIXEL_THRESHOLD,
  FULL_PAGE_VIEWPORT_HEIGHT_RATIO,
  PERCEPTIBLE_DIFF_CONTRADICTION_RATIO,
  applyIgnoreRegions as zeroIgnoreRegions,
  buildAntiAliasedMask as buildAntiAliasedMaskSignal,
  buildIgnoreMask,
  buildComparisonHeadline,
  classifyIgnoreRegionEntries,
  buildVerifiedInsetCandidates,
  clusterDiffPixels,
  clusterDiffPixelsGridDetailed,
  comparePixels,
  correctCaptureShiftPixels,
  detectCaptureShift,
  generateMatchSuggestion,
  matchDiffRegionsToNodes,
  resolveAlignment,
  type AnchorCheckReport,
  type AnchorRegion,
  type CompareDesignResult,
  type ClusterCollapse,
  type ClusterTelemetry,
  type CropRegion,
  type FigmaNode,
  type GridClusterOptions,
  type GridSummary,
  type IgnoreRegion,
  type IgnoreRegionConfigEntry,
  type IgnoreRegionCoordinateContext,
  type Alignment,
} from "@figdiff/shared";

import { evaluateAnchorRegions } from "./anchor-check-service.js";
import { buildDiffReport } from "./diff-report-builder.js";

// 巨大画像のデコードでプロセスを OOM させないための上限。
const MAX_INPUT_PIXELS = 40_000_000;

// 比較パイプラインが扱う作業解像度の上限。これを超える入力は
// アスペクト比を保ったまま縮小し、design / screenshot 双方を
// 同じ比率で揃えてから pixelmatch にかける。
const MAX_COMPARE_PIXELS = 24_000_000;

type SharpBufferInput = Parameters<typeof sharp>[0];
type SharpOptions = NonNullable<Parameters<typeof sharp>[1]>;
interface SharpCreateOptions extends SharpOptions {
  create: NonNullable<SharpOptions["create"]>;
}
type SharpInput = SharpBufferInput | SharpCreateOptions;

// 全 sharp() 呼び出しで OOM ガードを必ず有効にする。
function createSharp(input?: SharpInput, options?: SharpOptions): Sharp {
  const guardedOptions = { ...options, limitInputPixels: MAX_INPUT_PIXELS };
  if (input === undefined) {
    return sharp(guardedOptions);
  }
  if (typeof input === "object" && "create" in input) {
    return sharp({ ...input, limitInputPixels: MAX_INPUT_PIXELS });
  }
  return sharp(input, guardedOptions);
}

type ClusterMode = "auto" | "grid" | "flood";

interface CompareImagesOptions {
  designBase64: string;
  screenshotBase64: string;
  threshold?: number;
  cropRegion?: CropRegion;
  clusterMode?: ClusterMode;
  gridOptions?: GridClusterOptions;
  // whole-frame fallback の regionScore を元の Figma node に紐付けるための node id。
  figmaNodeId?: string;
  // 既知の意図的差分マスク。各矩形内の差分ピクセルは matchRate / clustering から除外。
  // 矩形は cropRegion 適用後の座標系 (= screenshot ピクセル座標) で指定する。
  ignoreRegions?: IgnoreRegion[];
  ignoreRegionEntries?: IgnoreRegionConfigEntry[];
  ignoreRegionFileKey?: string;
  ignoreRegionNodeId?: string;
  // crop が共通範囲を持たず中止された場合に使う、crop 前の完全な mask 集合。
  fallbackIgnoreRegions?: IgnoreRegion[];
  // runner が端末 preset と crop 条件から内部検証した status bar 高さ。
  // user region の label から推測すると偽装できるため、別経路で渡す。
  verifiedSystemUiTopInset?: number;
  // 背景の塗りが無いノードを、どの色の上に置いて評価するか (#RRGGBB)。既定は白。
  designBackground?: string;
  // contents_only: true の Figma 書き出しのように、完全透明な design 画素が
  // 「デザインがその位置に色を指定していない」ことを表す比較か。このときだけ
  // 完全透明画素を採点から外す。ローカル PNG の透明は意図的な穴 (角丸の透過等)
  // のこともあるため、外すと実装側だけの追加内容を検出できなくなる。
  treatTransparentDesignAsUnspecified?: boolean;
  // スクロールせず1画面だけ撮った端末撮影か。画面外の行は「撮っていない」だけで
  // 「実装に無い」とは言えないので、このときは下端へ行を足して差分に数えない。
  screenshotIsSingleViewport?: boolean;
  // 同幅・異高の入力で位置整合を検査する宣言アンカー。
  // 座標は design_source 画像のピクセル座標。未指定時はピクセル比較のみ。
  anchors?: AnchorRegion[];
  // 採点領域ごとの局所平行移動の許容上限 (px)。opt-in: 未指定時は 1px の
  // 座標差でも従来どおり FAIL を維持する (designdiff#230)。
  localAlignmentTolerancePx?: number;
  // same-token-rasterization 分類を合否に効かせるかの opt-in。
  // 既定では分類は証拠として残るだけで採点を変えない (designdiff#230)。
  rasterizationTolerance?: boolean;
  /** 時系列の対応づけ用の一致率 (0-100) を受け取る。色差の許容値は threshold と 0.1 の小さい方。 */
  onAlignmentMatchRate?: (matchRate: number) => void;
}

interface ComparisonGeometry {
  cropRegion?: CropRegion;
  ignoreRegions?: IgnoreRegion[];
  fallbackIgnoreRegions?: IgnoreRegion[];
  verifiedSystemUiTopInset?: number;
}

export const classifyAlignmentSource = (
  alignment: Pick<Alignment, "translation" | "applied">,
  verifiedSystemUiTopInset: number | undefined,
): Alignment["source"] => {
  if (
    alignment.applied &&
    verifiedSystemUiTopInset !== undefined &&
    alignment.translation.x === 0 &&
    alignment.translation.y === verifiedSystemUiTopInset
  ) {
    return "verified-system-ui";
  }
  if (alignment.translation.x !== 0 || alignment.translation.y !== 0) {
    return "auto";
  }
  return "none";
};

interface ImageDimensions {
  width: number;
  height: number;
}

const clipIgnoreRegions = (
  regions: readonly IgnoreRegion[] | undefined,
  width: number,
  height: number,
): IgnoreRegion[] => {
  return (regions ?? []).flatMap((region) => {
    const left = Math.max(0, Math.floor(region.x));
    const top = Math.max(0, Math.floor(region.y));
    const right = Math.min(width, Math.floor(region.x + region.width));
    const bottom = Math.min(height, Math.floor(region.y + region.height));
    if (right <= left || bottom <= top) return [];
    return [
      {
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
        ...(region.label === undefined ? {} : { label: region.label }),
      },
    ];
  });
};

function scaleRegionToWorkingPixels(
  region: CropRegion,
  scaleX: number,
  scaleY: number,
): CropRegion {
  const left = Math.floor(region.x * scaleX);
  const top = Math.floor(region.y * scaleY);
  const right = Math.ceil((region.x + region.width) * scaleX);
  const bottom = Math.ceil((region.y + region.height) * scaleY);
  return {
    x: left,
    y: top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
  };
}

export function scaleComparisonGeometry(
  geometry: ComparisonGeometry,
  nativeDimensions: ImageDimensions,
  workingDimensions: ImageDimensions,
): ComparisonGeometry {
  if (
    !Number.isFinite(nativeDimensions.width) ||
    !Number.isFinite(nativeDimensions.height) ||
    !Number.isFinite(workingDimensions.width) ||
    !Number.isFinite(workingDimensions.height) ||
    nativeDimensions.width <= 0 ||
    nativeDimensions.height <= 0 ||
    workingDimensions.width <= 0 ||
    workingDimensions.height <= 0
  ) {
    throw new Error("Image dimensions must be positive when scaling comparison geometry");
  }
  if (
    nativeDimensions.width === workingDimensions.width &&
    nativeDimensions.height === workingDimensions.height
  ) {
    return geometry;
  }

  const scaleX = workingDimensions.width / nativeDimensions.width;
  const scaleY = workingDimensions.height / nativeDimensions.height;
  return {
    cropRegion: geometry.cropRegion
      ? scaleRegionToWorkingPixels(geometry.cropRegion, scaleX, scaleY)
      : undefined,
    ignoreRegions: geometry.ignoreRegions?.map((region) => ({
      ...scaleRegionToWorkingPixels(region, scaleX, scaleY),
      label: region.label,
    })),
    fallbackIgnoreRegions: geometry.fallbackIgnoreRegions?.map((region) => ({
      ...scaleRegionToWorkingPixels(region, scaleX, scaleY),
      label: region.label,
    })),
    verifiedSystemUiTopInset:
      geometry.verifiedSystemUiTopInset === undefined
        ? undefined
        : Math.max(
            1,
            // 上端maskは矩形の右下を切り上げるため、alignment候補も同じ境界を見る。
            Math.ceil(geometry.verifiedSystemUiTopInset * scaleY),
          ),
  };
}

// Above this total pixel count, "auto" picks grid clustering. Full-page PC
// screenshots (1512×900+ ≈ 1.36M) clear the bar; SP-only or small component
// crops stay on flood-fill, where the legacy behaviour works well.
const AUTO_GRID_PIXEL_THRESHOLD = 1_000_000;
const GRID_SUMMARY_TARGET_CELL_SIZE = 320;
const GRID_SUMMARY_MAX_ROWS = 24;
const GRID_SUMMARY_MAX_COLS = 12;
const DEFAULT_GRID_BUDGET_OPTIONS = {
  maxWallMs: 5000,
  maxRegions: 100,
  maxHotCellRatio: 0.5,
  fallbackToFlood: true,
} satisfies GridClusterOptions;
const FLOOD_FALLBACK_MAX_PIXELS = 1_800_000;
const QUICK_TILE_SIZE = 192;
const QUICK_TILE_DIFF_THRESHOLD = 16;
const QUICK_TILE_MAX_REGIONS = 60;
const QUICK_TILE_BUDGET_MS = 1500;

const PUBLIC_EXPORT_REDACTION_COLOR = { r: 0, g: 0, b: 0, alpha: 1 };

// 背景の塗りが無いノードを置く既定の下地。実装側の画面が白地で描かれることが多い。
const DEFAULT_DESIGN_BACKGROUND = "#FFFFFF";

/**
 * 解釈できない指定を投げずに白へ倒す。ここで例外を投げると、色の書き方を
 * 1文字間違えただけで比較そのものが実行できなくなる。既定と同じ白へ落ちれば、
 * 少なくとも従来どおりの結果は得られる。
 */
export function parseBackgroundColor(value: string): { r: number; g: number; b: number } {
  const hex = value.trim().replace(/^#/, "");
  const expanded =
    hex.length === 3
      ? hex
          .split("")
          .map((char) => char + char)
          .join("")
      : hex;
  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) {
    return { r: 255, g: 255, b: 255 };
  }
  return {
    r: Number.parseInt(expanded.slice(0, 2), 16),
    g: Number.parseInt(expanded.slice(2, 4), 16),
    b: Number.parseInt(expanded.slice(4, 6), 16),
  };
}

function isWhite(color: { r: number; g: number; b: number }): boolean {
  return color.r === 255 && color.g === 255 && color.b === 255;
}

export function hasTransparentPixel(pixels: Uint8ClampedArray): boolean {
  for (let index = 3; index < pixels.length; index += 4) {
    if (pixels[index] !== 255) {
      return true;
    }
  }
  return false;
}

/**
 * 透明・半透明の画素を background の上に置いて不透明にする。
 *
 * pixelmatch は半透明を白へ混ぜて評価するので一致率は妥当に出るが、
 * 構造・色・輪郭を測る側は生の RGB を読むため、透明が黒として入る。
 * 背景の塗りが無い Figma ノードを白地の実装と比べると、そこだけで
 * 「一致率は高いのに構造一致は0%」という食い違いが起きる。
 */
export function flattenTransparentPixels(
  pixels: Uint8ClampedArray,
  background: { r: number; g: number; b: number },
): void {
  // 4で割り切れない長さは RGBA として壊れている。最後の1画素の透明度が
  // 読めず NaN を書き込んで黙って絵を壊すより、その場で止める。
  if (pixels.length % 4 !== 0) {
    throw new Error(`RGBA buffer length must be a multiple of 4: got ${pixels.length}`);
  }

  for (let index = 0; index < pixels.length; index += 4) {
    const alpha = pixels[index + 3];
    if (alpha === 255) {
      continue;
    }
    const ratio = alpha / 255;
    pixels[index] = Math.round(pixels[index] * ratio + background.r * (1 - ratio));
    pixels[index + 1] = Math.round(pixels[index + 1] * ratio + background.g * (1 - ratio));
    pixels[index + 2] = Math.round(pixels[index + 2] * ratio + background.b * (1 - ratio));
    pixels[index + 3] = 255;
  }
}

/**
 * design 側で何も描かれていない画素 (alpha = 0) のマスク。
 *
 * 完全透明の画素は「デザインがこの位置に色を指定していない」ことを表す。
 * Figma の contents_only: true 書き出しはフレーム自身の背景塗りを落とす
 * ため、フレームの大部分がこの状態になる。白を敷いて採点に使うと、
 * 実装側の実際の背景 (グラデーション等) との差が偽の色差分になる。
 * 半透明 (0 < alpha < 255) の画素は塗り自体は指定されており、縁の
 * アンチエイリアスでもあるため、従来どおり下地を敷いて比べる。
 */
export const buildDesignUnspecifiedMask = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  contentBounds?: PaddingMask,
): Uint8Array => {
  const expectedLength = width * height * 4;
  // 長さが宣言寸法と食い違うとき、走査が範囲外を読むか末端を無視する。
  // 黙って進むと「全部不透明」と「一部透明」を混ぜるので、その場で止める。
  if (pixels.length !== expectedLength) {
    throw new Error(
      `Pixel buffer length must equal ${width}x${height} RGBA: got ${pixels.length}, expected ${expectedLength}`,
    );
  }
  const mask = new Uint8Array(width * height);
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    const insideContent =
      contentBounds === undefined ||
      (x >= contentBounds.left &&
        x < contentBounds.left + contentBounds.width &&
        y >= contentBounds.top &&
        y < contentBounds.top + contentBounds.height);
    if (insideContent && pixels[pixel * 4 + 3] === 0) {
      mask[pixel] = 1;
    }
  }
  return mask;
};

/**
 * 2つの無視マスクを論理和で 1 枚にする。採点に渡すマスクだけを合成し、
 * pixelmatch / matchRate に使う元のマスクは変更しない。base が無い比較
 * (ユーザー指定の ignore 領域が空) では extra をそのまま返す。
 */
export const mergeIgnoreMasks = (base: Uint8Array | undefined, extra: Uint8Array): Uint8Array => {
  if (base === undefined) {
    return extra;
  }
  if (base.length !== extra.length) {
    throw new Error(
      `Ignore mask lengths must match to merge: got ${base.length} and ${extra.length}`,
    );
  }
  const merged = new Uint8Array(base.length);
  for (let index = 0; index < base.length; index += 1) {
    merged[index] = base[index] === 1 || extra[index] === 1 ? 1 : 0;
  }
  return merged;
};

const countMaskPixels = (mask: Uint8Array): number => {
  let count = 0;
  for (const value of mask) {
    if (value === 1) count += 1;
  }
  return count;
};

const zeroMaskedPixels = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  mask: Uint8Array | undefined,
): void => {
  if (!mask) return;
  for (let index = 0; index < mask.length; index += 1) {
    if (mask[index] !== 1) continue;
    const offset = index * 4;
    designPixels.fill(0, offset, offset + 4);
    screenshotPixels.fill(0, offset, offset + 4);
  }
};

interface ScreenshotBottomPaddingInput {
  designNativeWidth: number;
  screenshotNativeWidth: number;
  designWidth: number;
  designHeight: number;
  screenshotWidth: number;
  screenshotHeight: number;
  cropRequested: boolean;
}

const isPositiveInteger = (value: number): boolean => Number.isInteger(value) && value > 0;

/**
 * 縮めずに上端揃えで比べるとき、スクリーンショット下端へ足す行数を返す。対象外は 0。
 *
 * 幅を合わせるために design を拡縮した入力は、撮影条件そのものが違う可能性が
 * あるので従来の contain 正規化と幅不一致の診断に任せる。高さ比が
 * full_page_vs_viewport の閾値を超える design は単一ビューポート撮影との比較と
 * 見なされ、縮小して重ねる従来経路と診断がその前提で組まれている。
 * 足した後の画素数が作業上限を超える場合も、メモリ上限を守るため従来経路へ戻す。
 */
export const resolveScreenshotBottomPaddingRows = (input: ScreenshotBottomPaddingInput): number => {
  if (input.cropRequested) return 0;
  if (
    !isPositiveInteger(input.designNativeWidth) ||
    !isPositiveInteger(input.screenshotNativeWidth) ||
    !isPositiveInteger(input.designWidth) ||
    !isPositiveInteger(input.designHeight) ||
    !isPositiveInteger(input.screenshotWidth) ||
    !isPositiveInteger(input.screenshotHeight)
  ) {
    return 0;
  }
  if (input.designNativeWidth !== input.screenshotNativeWidth) return 0;
  if (input.designWidth !== input.screenshotWidth) return 0;
  if (input.designHeight <= input.screenshotHeight) return 0;
  if (input.designHeight / input.screenshotHeight > FULL_PAGE_VIEWPORT_HEIGHT_RATIO) return 0;
  if (input.designWidth * input.designHeight > MAX_COMPARE_PIXELS) return 0;
  return input.designHeight - input.screenshotHeight;
};

// contain 合成の余白と同じく透明で足す。後段で比較の下地色へ平坦化されるので、
// 採点側では「何も描かれていない背景」として扱われ、特定の色を捏造しない。
const padImageBottom = async (buffer: Buffer, rows: number): Promise<Buffer> => {
  if (rows <= 0) return buffer;
  return createSharp(buffer)
    .ensureAlpha()
    .extend({ bottom: rows, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();
};

// 行範囲を扱う関数で startRow の丸め方を揃える。片方だけ直すと mask と塗りの範囲がずれる。
const clampStartRow = (height: number, startRow: number): number =>
  Math.max(0, Math.min(height, startRow));

// startRow 以降の行を足した mask を返す。足す行が無ければ元の mask をそのまま返し、
// 従来経路の mask の実体を変えない。
const maskRowsFrom = (
  base: Uint8Array | undefined,
  width: number,
  height: number,
  startRow: number,
): Uint8Array | undefined => {
  const clampedStart = clampStartRow(height, startRow);
  if (clampedStart >= height) return base;
  const rows = new Uint8Array(width * height);
  rows.fill(1, clampedStart * width, width * height);
  return mergeIgnoreMasks(base, rows);
};

interface MissingRowsCompareInput {
  designPixels: Uint8ClampedArray;
  screenshotPixels: Uint8ClampedArray;
  diffPixelData: Uint8ClampedArray;
  width: number;
  height: number;
  // スクリーンショットに実際の画素がある行数。これより下は下端に足した行。
  screenshotContentHeight: number;
  ignoreMask: Uint8Array | undefined;
  threshold: number;
}

/**
 * 足した行は撮影側に内容が無い。透明の下地と design の白地が偶然一致しても
 * 「実装に無い行」であることは変わらないので、pixelmatch には両方に画素がある
 * 範囲だけを渡し、足した行は ignore mask 外を全て差分として数える。
 */
const comparePixelsWithMissingScreenshotRows = (input: MissingRowsCompareInput): number => {
  const { width, height, screenshotContentHeight, threshold } = input;
  if (screenshotContentHeight >= height) {
    return comparePixels(
      input.designPixels,
      input.screenshotPixels,
      input.diffPixelData,
      width,
      height,
      { threshold, diffMask: true },
    );
  }
  if (screenshotContentHeight <= 0) {
    throw new Error(`Screenshot content height must be positive: got ${screenshotContentHeight}`);
  }
  const overlapLength = width * screenshotContentHeight * 4;
  const overlapDiffPixelCount = comparePixels(
    input.designPixels.subarray(0, overlapLength),
    input.screenshotPixels.subarray(0, overlapLength),
    input.diffPixelData.subarray(0, overlapLength),
    width,
    screenshotContentHeight,
    { threshold, diffMask: true },
  );
  return (
    overlapDiffPixelCount +
    paintMissingScreenshotRows(
      input.diffPixelData,
      width,
      height,
      screenshotContentHeight,
      input.ignoreMask,
    )
  );
};

// pixelmatch の差分色と同じ赤で塗る。戻り値は ignore mask 外で塗った画素数で、
// diffPixelCount に足して一致率の分母・分子を揃える。
const paintMissingScreenshotRows = (
  diffPixelData: Uint8ClampedArray,
  width: number,
  height: number,
  startRow: number,
  ignoreMask: Uint8Array | undefined,
): number => {
  if (diffPixelData.length !== width * height * 4) {
    throw new Error(
      `Diff buffer length must equal ${width}x${height} RGBA: got ${diffPixelData.length}`,
    );
  }
  const clampedStart = clampStartRow(height, startRow);
  let paintedCount = 0;
  for (let index = clampedStart * width; index < width * height; index += 1) {
    if (ignoreMask?.[index] === 1) continue;
    const offset = index * 4;
    diffPixelData[offset] = 255;
    diffPixelData[offset + 1] = 0;
    diffPixelData[offset + 2] = 0;
    diffPixelData[offset + 3] = 255;
    paintedCount += 1;
  }
  return paintedCount;
};

export async function redactImageBase64ForPublicExport(
  imageBase64: string,
  ignoreRegions: readonly IgnoreRegion[] | undefined,
): Promise<string> {
  if (!ignoreRegions || ignoreRegions.length === 0) {
    return imageBase64;
  }

  const imageBuffer = Buffer.from(imageBase64, "base64");
  const metadata = await createSharp(imageBuffer).metadata();
  const width = metadata.width ?? 0;
  const height = metadata.height ?? 0;
  if (width === 0 || height === 0) {
    throw new Error("Invalid image dimensions");
  }

  const overlays = ignoreRegions
    .map((region) => clipIgnoreRegion(region, width, height))
    .filter((region): region is NonNullable<typeof region> => region !== null)
    .map((region) => ({
      input: {
        create: {
          width: region.width,
          height: region.height,
          channels: 4 as const,
          background: PUBLIC_EXPORT_REDACTION_COLOR,
        },
      },
      left: region.left,
      top: region.top,
    }));

  if (overlays.length === 0) {
    return imageBase64;
  }

  // public export では顧客デザイン断片を残さないため、不透明な単色で上書きする。
  const redactedBuffer = await createSharp(imageBuffer)
    .ensureAlpha()
    .composite(overlays)
    .png()
    .toBuffer();
  return redactedBuffer.toString("base64");
}

function clipIgnoreRegion(
  region: IgnoreRegion,
  imageWidth: number,
  imageHeight: number,
): { left: number; top: number; width: number; height: number } | null {
  const left = Math.max(0, Math.floor(region.x));
  const top = Math.max(0, Math.floor(region.y));
  const right = Math.min(imageWidth, Math.floor(region.x + region.width));
  const bottom = Math.min(imageHeight, Math.floor(region.y + region.height));
  if (right <= left || bottom <= top) {
    return null;
  }
  return { left, top, width: right - left, height: bottom - top };
}

interface PaddingMask {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface GridCellGeometry {
  row: number;
  col: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface ClusterDiffResult {
  diffRegions: CompareDesignResult["diffRegions"];
  clusterTelemetry: ClusterTelemetry;
  clusterCollapse?: ClusterCollapse;
  coarseRegionKeys?: ReadonlySet<string>;
}

const coarseRegionKey = (x: number, y: number, width: number, height: number): string =>
  `${x},${y},${width},${height}`;

// 分割を諦めたときに、次に何を疑えばよいかを毎回同じ順で示す。
// ここが空だと「60箇所直せ」という読み方に戻ってしまう。
// 分割を諦めた理由のうち、「差分が全面に広がっている」と言い切れるもの。
// 時間切れ (wall-budget-exceeded) は処理が重かっただけで、広がりの証拠にならない。
// 領域数超過 (region-count-exceeded) は逆に「独立した差分が多すぎる」状態で、
// ホットセル比の上限を超えた場合 (hot-cell-ratio-exceeded) にだけ全面への広がりが言える。
function isWidespreadDiffReason(
  reason: NonNullable<ClusterTelemetry["fallbackReason"]>,
): reason is "hot-cell-ratio-exceeded" {
  return reason === "hot-cell-ratio-exceeded";
}

const CLUSTER_COLLAPSE_CHECKS = [
  "撮影条件が設計と揃っているか（撮影幅・倍率・スクロール位置）",
  "比較元のFigmaフレームが、撮影した画面と同じものか",
  "実装がまだ着手前の状態になっていないか",
];

interface QuickTileCandidate {
  left: number;
  top: number;
  width: number;
  height: number;
  diffPixelCount: number;
}

const isVisibleDiffPixelAtIndex = (diffPixelData: Uint8ClampedArray, idx: number): boolean => {
  const red = diffPixelData[idx];
  const green = diffPixelData[idx + 1];
  const blue = diffPixelData[idx + 2];
  const alpha = diffPixelData[idx + 3];

  return (
    !(alpha === 0 && red === 0 && green === 0 && blue === 0) && (red !== green || green !== blue)
  );
};

// buildDiffReport の残差計測が、クラスタの bbox 全体ではなく実際の差分画素
// だけを除外するための 1 画素 1 バイトのマスク。疎なクラスタ (枠線だけ等) の
// 内側に広がる色ずれを残差から消さないための縮約で、クラスタが無い比較では
// 残差を測らないので呼び出し側で確保を省く。
const buildDiffPixelMask = (
  diffPixelData: Uint8ClampedArray,
  width: number,
  height: number,
): Uint8Array => {
  const mask = new Uint8Array(width * height);
  for (let index = 0; index < mask.length; index += 1) {
    if (isVisibleDiffPixelAtIndex(diffPixelData, index * 4)) {
      mask[index] = 1;
    }
  }
  return mask;
};

function clusterDiffRegions(args: {
  clusterMode: ClusterMode;
  totalPixelCount: number;
  diffPixelCount: number;
  diffPixelData: Uint8ClampedArray;
  width: number;
  height: number;
  gridOptions?: GridClusterOptions;
}): ClusterDiffResult {
  const { clusterMode, totalPixelCount, diffPixelCount, diffPixelData, width, height } = args;
  const gridOptions = { ...DEFAULT_GRID_BUDGET_OPTIONS, ...args.gridOptions };
  const useGrid =
    clusterMode === "grid" ||
    (clusterMode === "auto" && totalPixelCount >= AUTO_GRID_PIXEL_THRESHOLD);
  const clusterStartedAt = performance.now();
  let usedMode: "grid" | "flood" = useGrid ? "grid" : "flood";
  let fallbackReason: ClusterTelemetry["fallbackReason"];
  let diffRegions = useGrid ? [] : clusterDiffPixels(diffPixelData, width, height);
  let gridBudgetMs: number | undefined;
  let gridTruncatedRegions: CompareDesignResult["diffRegions"] | undefined;

  if (useGrid) {
    const gridResult = clusterDiffPixelsGridDetailed(diffPixelData, width, height, gridOptions);
    diffRegions = gridResult.regions;
    gridBudgetMs = gridResult.budgetMs;
    gridTruncatedRegions = gridResult.truncatedRegions;
    if (gridResult.aborted) {
      fallbackReason = gridResult.abortReason;
    }
  }

  const shouldSkipFloodFallback =
    useGrid &&
    totalPixelCount > FLOOD_FALLBACK_MAX_PIXELS &&
    (fallbackReason === "wall-budget-exceeded" ||
      fallbackReason === "hot-cell-ratio-exceeded" ||
      fallbackReason === "region-count-exceeded");

  if (
    useGrid &&
    gridOptions.fallbackToFlood !== false &&
    diffRegions.length === 0 &&
    diffPixelCount > 0 &&
    !shouldSkipFloodFallback
  ) {
    usedMode = "flood";
    fallbackReason = fallbackReason ?? "grid-empty-with-diff";
    diffRegions = clusterDiffPixels(diffPixelData, width, height);
  }
  // 差分が広すぎて分割できなかった場合。以前はここで作った等間隔タイルを
  // そのまま差分領域として返していたが、タイルは位置の手がかりを持たない。
  // 「直す場所がタイルの数だけある」と読めてしまうので、領域としては返さず、
  // 分割できなかったという事実として返す。
  let clusterCollapse: ClusterCollapse | undefined;
  const coarseRegionKeys = new Set<string>();
  if (useGrid && diffRegions.length === 0 && diffPixelCount > 0 && shouldSkipFloodFallback) {
    fallbackReason = fallbackReason ?? "grid-empty-with-diff";
    if (fallbackReason === "region-count-exceeded" && gridTruncatedRegions !== undefined) {
      // 格子は実領域まで計算できている。件数が多いだけなら固定タイルへ
      // 丸めず、grid の上限へ絞った密な領域を返す。
      diffRegions = gridTruncatedRegions;
    }
  }
  if (useGrid && diffRegions.length === 0 && diffPixelCount > 0 && shouldSkipFloodFallback) {
    const coarseTiles = clusterDiffPixelsQuickTiles(diffPixelData, width, height);
    fallbackReason = fallbackReason ?? "grid-empty-with-diff";
    if (isWidespreadDiffReason(fallbackReason)) {
      clusterCollapse = {
        collapsed: true,
        reason: fallbackReason,
        coarseTileCount: coarseTiles.length,
        message:
          "差分が画面全体に広がっているため、直す場所を領域に分けられませんでした。個別のCSS修正へ進む前に、比較の前提を先に確認してください。",
        checks: CLUSTER_COLLAPSE_CHECKS,
      };
    } else {
      // 時間切れや領域数超過は「差分が全面に広がっている」証拠にならない。
      // 局所的な差分が多いだけでも大きい画像なら起きる。
      // せっかく見つけた大まかな位置を捨てずに返す。
      diffRegions = coarseTiles;
      for (const region of coarseTiles) {
        coarseRegionKeys.add(
          coarseRegionKey(
            region.bounds.x,
            region.bounds.y,
            region.bounds.width,
            region.bounds.height,
          ),
        );
      }
    }
  }

  return {
    diffRegions,
    clusterCollapse,
    coarseRegionKeys,
    clusterTelemetry: {
      requestedMode: clusterMode,
      usedMode,
      fallbackUsed: fallbackReason !== undefined,
      fallbackReason,
      wallMs: Math.max(0, Math.round((performance.now() - clusterStartedAt) * 100) / 100),
      budgetMs: gridBudgetMs,
      regionCount: diffRegions.length,
    },
  };
}

function clusterDiffPixelsQuickTiles(
  diffPixelData: Uint8ClampedArray,
  width: number,
  height: number,
): CompareDesignResult["diffRegions"] {
  const cols = Math.ceil(width / QUICK_TILE_SIZE);
  const rows = Math.ceil(height / QUICK_TILE_SIZE);
  const startedAt = performance.now();
  const tiles: QuickTileCandidate[] = [];
  for (let row = 0; row < rows; row++) {
    const top = row * QUICK_TILE_SIZE;
    const bottom = Math.min(height, top + QUICK_TILE_SIZE);
    for (let col = 0; col < cols; col++) {
      const left = col * QUICK_TILE_SIZE;
      const right = Math.min(width, left + QUICK_TILE_SIZE);
      let count = 0;
      for (let y = top; y < bottom; y++) {
        const rowStartIndex = (y * width + left) * 4;
        const rowEndIndex = (y * width + right) * 4;
        for (let idx = rowStartIndex; idx < rowEndIndex; idx += 4) {
          if (isVisibleDiffPixelAtIndex(diffPixelData, idx)) {
            count++;
          }
        }
      }
      if (count >= QUICK_TILE_DIFF_THRESHOLD) {
        tiles.push({
          left,
          top,
          width: right - left,
          height: bottom - top,
          diffPixelCount: count,
        });
      }
      if (performance.now() - startedAt >= QUICK_TILE_BUDGET_MS) {
        break;
      }
    }
    if (performance.now() - startedAt >= QUICK_TILE_BUDGET_MS) {
      break;
    }
  }

  const topTiles = tiles
    .sort((a, b) => b.diffPixelCount - a.diffPixelCount || a.top - b.top || a.left - b.left)
    .slice(0, QUICK_TILE_MAX_REGIONS)
    .sort((a, b) => a.top - b.top || a.left - b.left);

  return topTiles.map((tile, index) => ({
    id: index,
    bounds: {
      x: tile.left,
      y: tile.top,
      width: tile.width,
      height: tile.height,
    },
    diffPixelCount: tile.diffPixelCount,
    nearbyNodeIds: [],
    nearbyNodeNames: [],
  }));
}

// #252: 実装差によるページ全体のズレで、本来一致する箇所が
// 差分化されるのを避けるためアンカーを合わせる。
function rowLuminanceProfile(
  pixels: Uint8Array | Buffer,
  width: number,
  height: number,
): Float64Array {
  const profile = new Float64Array(height);
  if (pixels.length < width * height * 4) {
    return profile;
  }
  for (let y = 0; y < height; y++) {
    let sum = 0;
    let opaqueCount = 0;
    const rowStart = y * width * 4;
    for (let x = 0; x < width; x++) {
      const i = rowStart + x * 4;
      if (pixels[i + 3] === 0) continue;
      sum += 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
      opaqueCount++;
    }
    profile[y] = opaqueCount > 0 ? sum / opaqueCount : 0;
  }
  return profile;
}

export function columnLuminanceProfile(
  pixels: Uint8Array | Buffer,
  width: number,
  height: number,
  rowStart = 0,
  rowEnd = height,
): Float64Array {
  const profile = new Float64Array(width);
  if (pixels.length < width * height * 4) {
    return profile;
  }
  const clippedRowStart = Math.max(0, Math.min(height, Math.floor(rowStart)));
  const clippedRowEnd = Math.max(clippedRowStart, Math.min(height, Math.floor(rowEnd)));
  for (let x = 0; x < width; x++) {
    let sum = 0;
    let opaqueCount = 0;
    for (let y = clippedRowStart; y < clippedRowEnd; y++) {
      const i = (y * width + x) * 4;
      if (pixels[i + 3] === 0) continue;
      sum += 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
      opaqueCount++;
    }
    profile[x] = opaqueCount > 0 ? sum / opaqueCount : 0;
  }
  return profile;
}

function windowedPearsonCorrelation(
  design: Float64Array,
  reference: Float64Array,
  offset: number,
): number {
  const len = design.length;
  let sumA = 0;
  let sumB = 0;
  let sumAB = 0;
  let sumA2 = 0;
  let sumB2 = 0;
  for (let i = 0; i < len; i++) {
    const a = design[i];
    const b = reference[offset + i];
    sumA += a;
    sumB += b;
    sumAB += a * b;
    sumA2 += a * a;
    sumB2 += b * b;
  }
  const n = len;
  const numerator = n * sumAB - sumA * sumB;
  const denomA = n * sumA2 - sumA * sumA;
  const denomB = n * sumB2 - sumB * sumB;
  const denominator = Math.sqrt(Math.max(denomA, 0) * Math.max(denomB, 0));
  return denominator === 0 ? 0 : numerator / denominator;
}

// 相関が弱すぎる場合は誤検出を避けるため従来位置へフォールバックする。
const MIN_CONFIDENT_ANCHOR_CORRELATION = 0.3;
const ANCHOR_OFFSET_SEARCH_BUDGET = 2000;
const PADDING_LUMINANCE_STDDEV_THRESHOLD = 8;
const PADDING_EDGE_RGB_DISTANCE_THRESHOLD = 15;
const PADDING_EDGE_SAMPLE_THICKNESS = 3;
const TOP_REFINED_ANCHOR_CANDIDATE_COUNT = 3;
export function detectBestAnchorOffset(
  designProfile: Float64Array,
  referenceProfile: Float64Array,
  maxOffset: number,
  fallbackOffset = 0,
): number {
  const safeMaxOffset = Math.min(maxOffset, referenceProfile.length - designProfile.length);
  const clampedFallback = Math.max(0, Math.min(fallbackOffset, Math.max(safeMaxOffset, 0)));
  if (
    safeMaxOffset <= 0 ||
    designProfile.length === 0 ||
    referenceProfile.length < designProfile.length
  ) {
    return clampedFallback;
  }
  const findBestOffsetInRange = (start: number, end: number, step: number) => {
    let bestOffset = clampedFallback;
    let bestScore = -Infinity;
    for (let offset = start; offset <= end; offset += step) {
      const score = windowedPearsonCorrelation(designProfile, referenceProfile, offset);
      if (score > bestScore) {
        bestScore = score;
        bestOffset = offset;
      }
    }
    return { bestOffset, bestScore };
  };
  const findTopOffsetsInRange = (start: number, end: number, step: number, count: number) => {
    const candidates: { bestOffset: number; bestScore: number }[] = [];
    for (let offset = start; offset <= end; offset += step) {
      const score = windowedPearsonCorrelation(designProfile, referenceProfile, offset);
      candidates.push({ bestOffset: offset, bestScore: score });
      candidates.sort((a, b) => b.bestScore - a.bestScore);
      if (candidates.length > count) candidates.pop();
    }
    return candidates;
  };

  const stride =
    safeMaxOffset > ANCHOR_OFFSET_SEARCH_BUDGET
      ? Math.ceil(safeMaxOffset / ANCHOR_OFFSET_SEARCH_BUDGET)
      : 1;
  if (stride === 1) {
    const { bestOffset, bestScore } = findBestOffsetInRange(0, safeMaxOffset, 1);
    return bestScore >= MIN_CONFIDENT_ANCHOR_CORRELATION ? bestOffset : clampedFallback;
  }

  const stridedCandidates = findTopOffsetsInRange(
    0,
    safeMaxOffset,
    stride,
    TOP_REFINED_ANCHOR_CANDIDATE_COUNT,
  );
  const refinementRadius = stride;
  let refinedBest = { bestOffset: clampedFallback, bestScore: -Infinity };
  for (const candidate of stridedCandidates) {
    // 病的な反復パターンでは完全ではないが、単一候補だけの精密化より真のピークを落としにくくするため。
    const refinementStart = Math.max(0, candidate.bestOffset - refinementRadius);
    const refinementEnd = Math.min(safeMaxOffset, candidate.bestOffset + refinementRadius);
    const refinedCandidate = findBestOffsetInRange(refinementStart, refinementEnd, 1);
    if (refinedCandidate.bestScore > refinedBest.bestScore) {
      refinedBest = refinedCandidate;
    }
  }
  return refinedBest.bestScore >= MIN_CONFIDENT_ANCHOR_CORRELATION
    ? refinedBest.bestOffset
    : clampedFallback;
}

export function zeroIgnoredPixelsForAnchor(
  rawPixels: Uint8Array | Buffer,
  width: number,
  height: number,
  ignoreRegions: readonly IgnoreRegion[] | undefined,
): Uint8Array | Buffer {
  if (!ignoreRegions || ignoreRegions.length === 0) {
    return rawPixels;
  }
  if (rawPixels.length < width * height * 4) {
    return rawPixels;
  }
  const anchorPixels = Buffer.from(rawPixels);
  for (const region of ignoreRegions) {
    const clipped = clipIgnoreRegion(region, width, height);
    if (clipped === null) continue;
    for (let y = clipped.top; y < clipped.top + clipped.height; y += 1) {
      const rowStart = y * width * 4;
      for (let x = clipped.left; x < clipped.left + clipped.width; x += 1) {
        anchorPixels[rowStart + x * 4 + 3] = 0;
      }
    }
  }
  return anchorPixels;
}

interface RgbMean {
  r: number;
  g: number;
  b: number;
}

function meanRgbForRegion(
  pixels: Uint8Array | Buffer,
  width: number,
  height: number,
  region: { left: number; top: number; width: number; height: number },
): { mean: RgbMean | null; luminanceStddev: number } {
  const left = Math.max(0, region.left);
  const top = Math.max(0, region.top);
  const right = Math.min(width, region.left + region.width);
  const bottom = Math.min(height, region.top + region.height);
  if (pixels.length < width * height * 4 || right <= left || bottom <= top) {
    return { mean: null, luminanceStddev: 0 };
  }

  let luminanceSum = 0;
  let luminanceSumSq = 0;
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let y = top; y < bottom; y += 1) {
    const rowStart = y * width * 4;
    for (let x = left; x < right; x += 1) {
      const i = rowStart + x * 4;
      if (pixels[i + 3] === 0) continue;
      const luminance = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
      luminanceSum += luminance;
      luminanceSumSq += luminance * luminance;
      r += pixels[i];
      g += pixels[i + 1];
      b += pixels[i + 2];
      count += 1;
    }
  }
  if (count === 0) return { mean: null, luminanceStddev: 0 };
  const luminanceMean = luminanceSum / count;
  const variance = Math.max(0, luminanceSumSq / count - luminanceMean * luminanceMean);
  return {
    mean: { r: r / count, g: g / count, b: b / count },
    luminanceStddev: Math.sqrt(variance),
  };
}

function rgbDistance(a: RgbMean, b: RgbMean): number {
  return Math.sqrt((a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2);
}

type PaddingGapEdge = "top" | "left" | "right" | "bottom";

function contentEdgeRegion(edge: PaddingGapEdge, width: number, height: number) {
  const thickness = Math.max(1, Math.min(PADDING_EDGE_SAMPLE_THICKNESS, width, height));
  switch (edge) {
    case "top":
      return { left: 0, top: 0, width, height: Math.min(thickness, height) };
    case "left":
      return { left: 0, top: 0, width: Math.min(thickness, width), height };
    case "right":
      return {
        left: Math.max(0, width - thickness),
        top: 0,
        width: Math.min(thickness, width),
        height,
      };
    case "bottom":
      return {
        left: 0,
        top: Math.max(0, height - thickness),
        width,
        height: Math.min(thickness, height),
      };
  }
}

export function isLikelyLetterboxPadding(
  pixels: Uint8Array | Buffer,
  width: number,
  height: number,
  region: { left: number; top: number; width: number; height: number },
  contentPixels: Uint8Array | Buffer,
  contentWidth: number,
  contentHeight: number,
  contentEdge: PaddingGapEdge,
): boolean {
  if (pixels.length < width * height * 4) {
    return true;
  }
  const gapStats = meanRgbForRegion(pixels, width, height, region);
  if (gapStats.mean === null) return true;
  if (gapStats.luminanceStddev > PADDING_LUMINANCE_STDDEV_THRESHOLD) return false;

  const edgeStats = meanRgbForRegion(
    contentPixels,
    contentWidth,
    contentHeight,
    contentEdgeRegion(contentEdge, contentWidth, contentHeight),
  );
  if (edgeStats.mean === null) return true;
  return rgbDistance(gapStats.mean, edgeStats.mean) <= PADDING_EDGE_RGB_DISTANCE_THRESHOLD;
}

function shouldUsePaddingMask(
  pixels: Uint8Array | Buffer,
  width: number,
  height: number,
  left: number,
  top: number,
  contentPixels: Uint8Array | Buffer,
  contentWidth: number,
  contentHeight: number,
): boolean {
  const rightGapWidth = width - (left + contentWidth);
  const bottomGapHeight = height - (top + contentHeight);
  const gapChecks: {
    edge: PaddingGapEdge;
    region: { left: number; top: number; width: number; height: number };
  }[] = [];
  if (top > 0)
    gapChecks.push({
      edge: "top",
      region: { left: 0, top: 0, width, height: top },
    });
  if (left > 0)
    gapChecks.push({
      edge: "left",
      region: { left: 0, top: 0, width: left, height },
    });
  if (rightGapWidth > 0) {
    gapChecks.push({
      edge: "right",
      region: {
        left: left + contentWidth,
        top: 0,
        width: rightGapWidth,
        height,
      },
    });
  }
  if (bottomGapHeight > 0) {
    gapChecks.push({
      edge: "bottom",
      region: {
        left: 0,
        top: top + contentHeight,
        width,
        height: bottomGapHeight,
      },
    });
  }
  return gapChecks.every(({ edge, region }) =>
    isLikelyLetterboxPadding(
      pixels,
      width,
      height,
      region,
      contentPixels,
      contentWidth,
      contentHeight,
      edge,
    ),
  );
}

/**
 * Compare two images and return diff analysis
 */
export async function compareImages(
  options: CompareImagesOptions,
  figmaRootNode?: FigmaNode,
  comparisonId?: string,
): Promise<CompareDesignResult> {
  const {
    designBase64,
    screenshotBase64,
    threshold = 0.1,
    clusterMode = "auto",
    gridOptions,
    figmaNodeId,
  } = options;
  const nativeCropRegion = options.cropRegion;
  let nativeIgnoreRegions = options.ignoreRegions;
  const nativeFallbackIgnoreRegions = options.fallbackIgnoreRegions;
  const nativeVerifiedSystemUiTopInset = options.verifiedSystemUiTopInset;
  let cropRegion = nativeCropRegion;
  let ignoreRegions = nativeIgnoreRegions;
  let fallbackIgnoreRegions = nativeFallbackIgnoreRegions;
  let verifiedSystemUiTopInset = nativeVerifiedSystemUiTopInset;

  // Decode base64 to buffers
  let designBuffer: Buffer = Buffer.from(designBase64, "base64");
  let screenshotBuffer: Buffer = Buffer.from(screenshotBase64, "base64");

  // Get original dimensions
  const designMeta = await createSharp(designBuffer).metadata();
  const screenshotMeta = await createSharp(screenshotBuffer).metadata();

  const designWidth = designMeta.width ?? 0;
  const designHeight = designMeta.height ?? 0;
  let screenshotWidth = screenshotMeta.width ?? 0;
  let screenshotHeight = screenshotMeta.height ?? 0;

  if (designWidth === 0 || designHeight === 0 || screenshotWidth === 0 || screenshotHeight === 0) {
    throw new Error("Invalid image dimensions");
  }

  const contextCropRegion = nativeCropRegion
    ? resolveAppliedCropRegion(nativeCropRegion, screenshotWidth, screenshotHeight)
    : null;
  const ignoreRegionContext: IgnoreRegionCoordinateContext = {
    canvas_width: contextCropRegion?.width ?? screenshotWidth,
    canvas_height: contextCropRegion?.height ?? screenshotHeight,
    design_original_width: designWidth,
    design_original_height: designHeight,
    screenshot_original_width: screenshotWidth,
    screenshot_original_height: screenshotHeight,
    file_key: options.ignoreRegionFileKey,
    node_id: options.ignoreRegionNodeId,
    crop_region: contextCropRegion ?? undefined,
  };
  const ignoreRegionResolution = classifyIgnoreRegionEntries(
    options.ignoreRegionEntries ?? [],
    ignoreRegionContext,
  );
  const resolvedPersistedRegions = ignoreRegionResolution.applicable.map(
    ({ x, y, width, height, label }) => ({ x, y, width, height, label }),
  );
  nativeIgnoreRegions = [...(nativeIgnoreRegions ?? []), ...resolvedPersistedRegions];
  ignoreRegions = nativeIgnoreRegions;

  // normalization レポートとアスペクト比診断は撮影時の実寸を使う。
  // 作業解像度ガードで縮小しても、報告値は native のまま維持する。
  const nativeScreenshotWidth = screenshotWidth;
  const nativeScreenshotHeight = screenshotHeight;

  // 作業ピクセル上限ガード: 大きい側 (スクショは縦長になりやすい) が
  // MAX_COMPARE_PIXELS を超えるとき、両画像を同じ比率で縮小して
  // 比較解像度を有界にする。同率で縮めることで座標系のズレを避ける。
  // design 側は後段で screenshot 幅に再正規化されるため、ここでは
  // 基準となる screenshot だけを物理的に縮小し、寸法を更新する。
  const screenshotPixelCount = screenshotWidth * screenshotHeight;
  if (screenshotPixelCount > MAX_COMPARE_PIXELS) {
    const capScale = Math.sqrt(MAX_COMPARE_PIXELS / screenshotPixelCount);
    // 両軸を四捨五入すると、端数が同時に切り上がった入力で24Mを再超過する。
    // 上限ガードなので縮小側へ丸め、後段が確実に予算内の実寸を見るようにする。
    const cappedWidth = Math.max(1, Math.floor(screenshotWidth * capScale));
    const cappedHeight = Math.max(1, Math.floor(screenshotHeight * capScale));
    screenshotBuffer = await createSharp(screenshotBuffer)
      .resize(cappedWidth, cappedHeight)
      .toBuffer();
    screenshotWidth = cappedWidth;
    screenshotHeight = cappedHeight;
    const scaledGeometry = scaleComparisonGeometry(
      {
        cropRegion: nativeCropRegion,
        ignoreRegions: nativeIgnoreRegions,
        fallbackIgnoreRegions: nativeFallbackIgnoreRegions,
        verifiedSystemUiTopInset: nativeVerifiedSystemUiTopInset,
      },
      { width: nativeScreenshotWidth, height: nativeScreenshotHeight },
      { width: screenshotWidth, height: screenshotHeight },
    );
    cropRegion = scaledGeometry.cropRegion;
    ignoreRegions = scaledGeometry.ignoreRegions;
    fallbackIgnoreRegions = scaledGeometry.fallbackIgnoreRegions;
    verifiedSystemUiTopInset = scaledGeometry.verifiedSystemUiTopInset;
  }

  // Resize design to match screenshot WIDTH first (maintaining aspect ratio)
  // This normalizes coordinate spaces before crop
  //
  // crop 前のこの寸法が、後段でノード bbox をスクリーンショット空間へ写すときの
  // 基準になる。crop 後の寸法を使うと、切り落とした分だけ倍率がずれる。
  let normalizedDesignHeight = designHeight;
  if (designWidth !== screenshotWidth) {
    const resizeHeight = Math.round(designHeight * (screenshotWidth / designWidth));
    normalizedDesignHeight = resizeHeight;
    designBuffer = await createSharp(designBuffer)
      .resize(screenshotWidth, resizeHeight)
      .ensureAlpha()
      .toBuffer();
  }

  // Apply crop region if provided (now both images are in the same coordinate space)
  // 片側の端に合わせて切り詰めると、もう片側に残る差分まで比較から消える。
  // 各画像で解決した矩形が一致する場合だけ、要求された範囲として扱う。
  const appliedCropRegion = (() => {
    if (!cropRegion) return null;
    const designCrop = resolveAppliedCropRegion(
      cropRegion,
      screenshotWidth,
      normalizedDesignHeight,
    );
    const screenshotCrop = resolveAppliedCropRegion(cropRegion, screenshotWidth, screenshotHeight);
    if (
      designCrop === null ||
      screenshotCrop === null ||
      designCrop.x !== screenshotCrop.x ||
      designCrop.y !== screenshotCrop.y ||
      designCrop.width !== screenshotCrop.width ||
      designCrop.height !== screenshotCrop.height
    ) {
      return null;
    }
    return designCrop;
  })();
  if (cropRegion && !appliedCropRegion) {
    const restoredPostCropIgnoreRegions = ignoreRegions?.length
      ? (() => {
          const screenshotCropOrigin = resolveAppliedCropOrigin(
            cropRegion,
            screenshotWidth,
            screenshotHeight,
          );
          if (!screenshotCropOrigin) {
            throw new Error(
              "Cannot restore post-crop ignore regions without a valid screenshot crop origin.",
            );
          }
          return ignoreRegions.map((region) => ({
            ...region,
            x: region.x + screenshotCropOrigin.x,
            y: region.y + screenshotCropOrigin.y,
          }));
        })()
      : [];
    if (fallbackIgnoreRegions?.length) {
      ignoreRegions = [...fallbackIgnoreRegions, ...restoredPostCropIgnoreRegions];
    } else if (restoredPostCropIgnoreRegions.length) {
      ignoreRegions = restoredPostCropIgnoreRegions;
    } else {
      ignoreRegions = nativeIgnoreRegions;
    }
    console.warn(
      "Crop region has no valid common image bounds; returning both original image buffers.",
    );
  }
  // design側が短い場合にscreenshot側だけ切り出すと、後段の再配置が要求外の
  // 領域を比較したように見せる。共通範囲が無い場合は両方とも元画像を使う。
  cropRegion = appliedCropRegion ?? undefined;
  // working crop は上限縮小後の座標。外部へ出す native 座標は、実際に適用した
  // working 矩形の両端を同じ倍率で戻す。端を切り上げるのは、縮小時の丸めで
  // native 側の比較範囲を欠落させないため。
  const nativeAppliedCropRegion = appliedCropRegion
    ? scaleWorkingCropToNative(
        appliedCropRegion,
        nativeScreenshotWidth,
        nativeScreenshotHeight,
        screenshotWidth,
        screenshotHeight,
      )
    : null;
  if (appliedCropRegion) {
    designBuffer = await cropImageBuffer(designBuffer, appliedCropRegion);
    screenshotBuffer = await cropImageBuffer(screenshotBuffer, appliedCropRegion);
  }

  // Get final dimensions after crop
  const finalDesignMeta = await createSharp(designBuffer).metadata();
  const finalScreenshotMeta = await createSharp(screenshotBuffer).metadata();
  const finalDesignWidth = finalDesignMeta.width ?? 0;
  const finalDesignHeight = finalDesignMeta.height ?? 0;
  const finalScreenshotWidth = finalScreenshotMeta.width ?? 0;
  const finalScreenshotHeight = finalScreenshotMeta.height ?? 0;

  // 同幅・異高の位置整合検査。contain-resize でつぶす前の、
  // 幅合わせ + crop 済みの両画像で宣言領域の実位置を同定する。
  // anchors 未指定の回は一切触らないので、既存の比較結果と変わらない。
  let anchorCheck: AnchorCheckReport | undefined;
  if (options.anchors !== undefined && options.anchors.length > 0) {
    const designRawForAnchors = await createSharp(designBuffer).ensureAlpha().raw().toBuffer();
    const screenshotRawForAnchors = await createSharp(screenshotBuffer)
      .ensureAlpha()
      .raw()
      .toBuffer();
    anchorCheck = evaluateAnchorRegions({
      designPixels: designRawForAnchors,
      designWidth: finalDesignWidth,
      designHeight: finalDesignHeight,
      screenshotPixels: screenshotRawForAnchors,
      screenshotWidth: finalScreenshotWidth,
      screenshotHeight: finalScreenshotHeight,
      anchors: options.anchors,
      transform: {
        scale: screenshotWidth / designWidth,
        offsetX: appliedCropRegion?.x ?? 0,
        offsetY: appliedCropRegion?.y ?? 0,
      },
    });
  }

  // contain 縮小は幅まで縮めるため、同幅のページでも全列が横へずれて同一の内容が
  // 二重に見える。幅が元から一致し高さ差が軽いときは縮めず、足りない行を
  // スクリーンショット下端に足して上端揃えで比べる。
  const screenshotBottomPaddingRows = resolveScreenshotBottomPaddingRows({
    designNativeWidth: designWidth,
    screenshotNativeWidth: nativeScreenshotWidth,
    designWidth: finalDesignWidth,
    designHeight: finalDesignHeight,
    screenshotWidth: finalScreenshotWidth,
    screenshotHeight: finalScreenshotHeight,
    cropRequested: nativeCropRegion !== undefined || options.screenshotIsSingleViewport === true,
  });
  screenshotBuffer = await padImageBottom(screenshotBuffer, screenshotBottomPaddingRows);
  const compareCanvasHeight = finalScreenshotHeight + screenshotBottomPaddingRows;

  // Resize design to match screenshot if still different (e.g., height mismatch after crop)
  let finalDesignBuffer: Buffer = designBuffer;
  let paddingMask: PaddingMask | null = null;
  let wasComposited = false;
  let appliedScale = 1;
  let compositedContentBounds: PaddingMask | undefined;
  // 合成した場合の貼り付け位置。ノード bbox を同じ空間へ写すときに要る。
  let compositeOffset = { x: 0, y: 0 };
  if (finalDesignWidth !== finalScreenshotWidth || finalDesignHeight !== compareCanvasHeight) {
    const scale = Math.min(
      finalScreenshotWidth / finalDesignWidth,
      finalScreenshotHeight / finalDesignHeight,
    );
    appliedScale = scale;
    const contentWidth = Math.max(1, Math.round(finalDesignWidth * scale));
    const contentHeight = Math.max(1, Math.round(finalDesignHeight * scale));

    const { data: contentRaw } = await createSharp(designBuffer)
      .resize(contentWidth, contentHeight, { fit: "fill" })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const { data: screenshotRawForAnchor } = await createSharp(screenshotBuffer)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const screenshotAnchorPixels = zeroIgnoredPixelsForAnchor(
      screenshotRawForAnchor,
      finalScreenshotWidth,
      finalScreenshotHeight,
      ignoreRegions,
    );
    const maxTop = finalScreenshotHeight - contentHeight;
    const maxLeft = finalScreenshotWidth - contentWidth;
    const top = detectBestAnchorOffset(
      rowLuminanceProfile(contentRaw, contentWidth, contentHeight),
      rowLuminanceProfile(screenshotAnchorPixels, finalScreenshotWidth, finalScreenshotHeight),
      maxTop,
    );
    const left = detectBestAnchorOffset(
      columnLuminanceProfile(contentRaw, contentWidth, contentHeight),
      columnLuminanceProfile(
        screenshotAnchorPixels,
        finalScreenshotWidth,
        finalScreenshotHeight,
        top,
        top + contentHeight,
      ),
      maxLeft,
      Math.floor(maxLeft / 2),
    );

    // 実 UI の新規帯を contain 余白として隠すと、検出すべき差分が消えてしまうため。
    paddingMask = shouldUsePaddingMask(
      screenshotRawForAnchor,
      finalScreenshotWidth,
      finalScreenshotHeight,
      left,
      top,
      contentRaw,
      contentWidth,
      contentHeight,
    )
      ? {
          left,
          top,
          width: contentWidth,
          height: contentHeight,
        }
      : null;
    wasComposited = true;
    compositeOffset = { x: left, y: top };
    compositedContentBounds = {
      left,
      top,
      width: contentWidth,
      height: contentHeight,
    };
    finalDesignBuffer = await createSharp({
      create: {
        width: finalScreenshotWidth,
        height: finalScreenshotHeight,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .composite([
        {
          input: contentRaw,
          raw: { width: contentWidth, height: contentHeight, channels: 4 },
          left,
          top,
        },
      ])
      .ensureAlpha()
      .toBuffer();
  }

  // Extract raw pixel data
  const designRaw = await (wasComposited
    ? createSharp(finalDesignBuffer, {
        raw: {
          width: finalScreenshotWidth,
          height: finalScreenshotHeight,
          channels: 4,
        },
      })
    : createSharp(finalDesignBuffer)
  )
    .ensureAlpha()
    .raw()
    .toBuffer();
  const screenshotRaw = await createSharp(screenshotBuffer).ensureAlpha().raw().toBuffer();

  const width = finalScreenshotWidth;
  const height = compareCanvasHeight;
  let screenshotPixels = Uint8ClampedArray.from(screenshotRaw);
  const originalDesignPixels = Uint8ClampedArray.from(designRaw);
  // 区間ずれは全体位置合わせより先に元画素で検出する。平行移動を採用した後では
  // ずれの符号が消え、固定要素との境界も反転して見えなくなるため。
  const captureShift =
    options.rasterizationTolerance === true
      ? detectCaptureShift(originalDesignPixels, screenshotPixels, width, height)
      : undefined;
  const captureShiftCorrection = captureShift
    ? correctCaptureShiftPixels(screenshotPixels, width, height, captureShift)
    : undefined;
  if (captureShiftCorrection) {
    screenshotPixels = captureShiftCorrection.pixels;
  }
  const userIgnoreMask = buildIgnoreMask(width, height, ignoreRegions);
  const ignoreMask = captureShiftCorrection
    ? (() => {
        const mask = mergeIgnoreMasks(userIgnoreMask.mask, captureShiftCorrection.vacuumMask);
        return { mask, maskedPixelCount: countMaskPixels(mask) };
      })()
    : userIgnoreMask;
  // 足した行は撮影側に画素が無いので、位置合わせの根拠に混ぜると透明な帯へ
  // design を寄せる偽の平行移動を拾う。両方に画素がある範囲だけで推定する。
  const alignmentIgnoreMask = maskRowsFrom(ignoreMask.mask, width, height, finalScreenshotHeight);
  const resolvedAlignment = resolveAlignment(
    originalDesignPixels,
    screenshotPixels,
    width,
    height,
    alignmentIgnoreMask,
    buildVerifiedInsetCandidates(verifiedSystemUiTopInset),
  );
  const alignmentSource = classifyAlignmentSource(
    resolvedAlignment.alignment,
    verifiedSystemUiTopInset,
  );
  resolvedAlignment.alignment.source = alignmentSource;
  const pixelmatchDesignPixels = resolvedAlignment.alignedDesignPixels;
  const alignedCompositedContentBounds = compositedContentBounds
    ? {
        ...compositedContentBounds,
        left:
          compositedContentBounds.left +
          (resolvedAlignment.applied ? resolvedAlignment.alignment.translation.x : 0),
        top:
          compositedContentBounds.top +
          (resolvedAlignment.applied ? resolvedAlignment.alignment.translation.y : 0),
      }
    : undefined;
  const reportDesignPixels = paddingMask
    ? Uint8ClampedArray.from(pixelmatchDesignPixels)
    : pixelmatchDesignPixels;

  if (paddingMask) {
    // contain の余白は比較対象ではないため、その領域だけをスクリーンショット側に合わせて差分から除外する。
    maskTransparentPaddingPixels(
      pixelmatchDesignPixels,
      screenshotPixels,
      width,
      height,
      paddingMask,
    );
    preserveLegacyWhitePaddingForReport(
      reportDesignPixels,
      width,
      height,
      paddingMask,
      parseBackgroundColor(options.designBackground ?? DEFAULT_DESIGN_BACKGROUND),
    );
  }

  // ignoreRegions 前処理: matchRate 算出の分母から引く mask ピクセル数を計算し、
  // 同じ範囲を design / screenshot 両方の入力ピクセルで同一色 (0,0,0,0) に
  // 揃えておく。こうすると pixelmatch がその範囲を「一致」として扱い、
  // 戻り値 diffPixelCount にも diff 可視化マークにも mask 範囲が含まれなくなる。
  const ignoreMaskResult = zeroIgnoreRegions(
    pixelmatchDesignPixels,
    screenshotPixels,
    width,
    height,
    ignoreRegions,
    ignoreMask,
  );
  // 補正で生じた真空帯は撮影に情報が無い。ユーザー指定の ignore と同じく
  // 両側を一致画素へ揃え、差分クラスタや全体色ずれの根拠に混ぜない。
  if (captureShiftCorrection) {
    zeroMaskedPixels(pixelmatchDesignPixels, screenshotPixels, captureShiftCorrection.vacuumMask);
  }
  const { maskedPixelCount } = ignoreMaskResult;
  // paddingMask がある (= design / screenshot 寸法不一致で contain resize した) 場合、
  // reportDesignPixels は pixelmatchDesignPixels と別実体のため、buildDiffReport
  // で意図的差分が再出現する。同じ mask を当てて足並みを揃える。
  // 戻り値のカウントはここでは使わない (元 zeroIgnoreRegions で既に集計済)。
  if (reportDesignPixels !== pixelmatchDesignPixels) {
    zeroIgnoreRegions(
      reportDesignPixels,
      screenshotPixels,
      width,
      height,
      ignoreRegions,
      ignoreMask,
    );
    if (captureShiftCorrection) {
      zeroMaskedPixels(reportDesignPixels, screenshotPixels, captureShiftCorrection.vacuumMask);
    }
  }

  // Run pixelmatch
  const diffPixelData = new Uint8ClampedArray(width * height * 4);
  const backgroundColor = parseBackgroundColor(
    options.designBackground ?? DEFAULT_DESIGN_BACKGROUND,
  );

  // 白以外を指定された場合は、画素どうしの比較にも同じ下地を敷いてから数える。
  // pixelmatch は半透明を白へ混ぜて見るので、敷かないと一致率と差分画像だけが
  // 白基準のまま残り、「構造は合格なのに画面が真っ赤」という食い違いになる。
  // 白のときは pixelmatch の内部処理と同じ結果になるので、触らずに残す。
  if (options.designBackground !== undefined && !isWhite(backgroundColor)) {
    flattenTransparentPixels(pixelmatchDesignPixels, backgroundColor);
    flattenTransparentPixels(screenshotPixels, backgroundColor);
  }

  // 足した行のうち、design がもともと色を指定していない行 (contents_only 書き出しで
  // 完全透明) は「撮影側に無い」とは言えない。採点側の未指定マスクと同じ条件で、
  // 差分の塗りと判定の両方から外し、一致率・差分画像・判定が食い違わないようにする。
  let missingRowsIgnoreMask = ignoreMaskResult.mask;
  if (
    screenshotBottomPaddingRows > 0 &&
    options.designBackground === undefined &&
    options.treatTransparentDesignAsUnspecified === true
  ) {
    const unspecifiedRows = new Uint8Array(width * height);
    let anyUnspecified = false;
    // 位置合わせ (dy < 0) で上へ寄せた design の下端は、寄せた先で透明になる。
    // その透明を未指定と見なすと、元の design にあった行まで差分と判定から外れる。
    // 未指定かどうかは位置合わせ前の design の画素で見る。
    for (let index = finalScreenshotHeight * width; index < width * height; index += 1) {
      if (originalDesignPixels[index * 4 + 3] === 0) {
        unspecifiedRows[index] = 1;
        anyUnspecified = true;
      }
    }
    if (anyUnspecified) {
      missingRowsIgnoreMask = mergeIgnoreMasks(ignoreMaskResult.mask, unspecifiedRows);
    }
  }

  const diffPixelCount = comparePixelsWithMissingScreenshotRows({
    designPixels: pixelmatchDesignPixels,
    screenshotPixels,
    diffPixelData,
    width,
    height,
    screenshotContentHeight: finalScreenshotHeight,
    ignoreMask: missingRowsIgnoreMask,
    threshold,
  });

  const totalPixelCount = width * height - maskedPixelCount;
  const toMatchRate = (count: number) =>
    totalPixelCount === 0
      ? 0
      : Math.round(((totalPixelCount - count) / totalPixelCount) * 100 * 100) / 100;
  const matchRate = toMatchRate(diffPixelCount);

  // 下の平坦化で画素が書き換わる前に測る。差分画像は要らないので出力の配列は確保しない。
  if (options.onAlignmentMatchRate) {
    const overlapHeight = Math.min(finalScreenshotHeight, height);
    const overlapLength = width * overlapHeight * 4;
    let alignmentDiffPixelCount = comparePixels(
      pixelmatchDesignPixels.subarray(0, overlapLength),
      screenshotPixels.subarray(0, overlapLength),
      undefined,
      width,
      overlapHeight,
      { threshold: Math.min(threshold, ALIGNMENT_PIXEL_THRESHOLD) },
    );
    for (let index = width * overlapHeight; index < width * height; index += 1) {
      if (missingRowsIgnoreMask?.[index] !== 1) alignmentDiffPixelCount += 1;
    }
    options.onAlignmentMatchRate(toMatchRate(alignmentDiffPixelCount));
  }

  // pixelmatch の threshold を越えず差分に数えられなかったが、threshold を 0 に
  // 下げた再比較では差分として数えられる画素数。ぼかし半径差のような低振幅の
  // 広域差分が diffPixelCount=0 / PASS に見える誤判定を、呼び出し側が見抜ける
  // ようにする (designdiff#218)。
  // 生の値差ではなく pixelmatch (threshold=0) で数え直すのは、「threshold を
  // 下げれば数えられる画素」だけに限定するため。生の値差で数えると AA 検出で
  // 除外される画素 (= 0 に下げても数えられない画素) まで混ざり、threshold を
  // 下げても消えない警告を出してしまう。
  // diffPixelCount > 0 のときは閾値を越えた差分が既に見えるため返さない。
  // ignore/padding mask 済みの領域は両側が同一値に揃えてあるのでここには入らない。
  const subThresholdDiffPixelCount =
    diffPixelCount === 0
      ? comparePixels(pixelmatchDesignPixels, screenshotPixels, undefined, width, height, {
          threshold: 0,
        })
      : undefined;
  // 判定と証拠を先に作る。矛盾で人間レビューへ回すとき、pixelmatch の閾値では
  // 1画素も差分にならないことがある。そのままだと差分画像が真っ黒、領域0件で
  // 「見てくれ」と渡すことになるので、見える差のあった画素を証拠として使う。
  // 判定へ渡す側を不透明化する。既定の白では pixelmatch の入力を触らないので
  // 一致率は変わらない。構造・色・輪郭を測る側は生の RGB を読むため、下地を
  // 敷かないと透明が黒として評価に入る。

  // ここに来る時点で pixelmatch は終わっており、元の透明度を読む処理はもう無い。
  // 複製すると、上限いっぱいの画像で 96MB の確保が増えて OOM の上限が形骸化する。
  // 同じ配列をそのまま塗り替える。
  // design_background で下地を明示した比較は「その色を敷いて比べる」という契約
  // なので従来どおり合成する。未指定かつ contents_only 書き出し (透明 = 背景未指定)
  // のときだけ、何も描かれていない画素 (alpha = 0) を採点対象から外す。
  // ローカル PNG の透明は意図的な穴のこともあるため外さない。
  // 不透明化の前に alpha を読まないとどの画素が該当か分からなくなるため、ここで先に作る。
  const designUnspecifiedMask =
    options.designBackground === undefined &&
    options.treatTransparentDesignAsUnspecified === true &&
    hasTransparentPixel(reportDesignPixels)
      ? buildDesignUnspecifiedMask(
          reportDesignPixels,
          width,
          height,
          alignedCompositedContentBounds,
        )
      : undefined;
  const designHasTransparent = hasTransparentPixel(reportDesignPixels);
  const screenshotHasTransparent = hasTransparentPixel(screenshotPixels);
  // AA 縁判定は生の RGBA (半透明画素の隣接判定が alpha を見る) を必要とする。
  // 不透明化で潰れた画素で AA マスクを作ると縁の判定が変わるため、透明画素が
  // ある回だけ塗り替え前のバッファを保存する。透明が無い回は元配列がそのまま
  // 使われるのでコピーは増えない。
  const designPixelsForAntiAlias = designHasTransparent
    ? Uint8ClampedArray.from(reportDesignPixels)
    : undefined;
  const screenshotPixelsForAntiAlias = screenshotHasTransparent
    ? Uint8ClampedArray.from(screenshotPixels)
    : undefined;
  if (designHasTransparent) {
    flattenTransparentPixels(reportDesignPixels, backgroundColor);
  }
  if (screenshotHasTransparent) {
    flattenTransparentPixels(screenshotPixels, backgroundColor);
  }
  const reportScreenshotPixels = screenshotPixels;
  // 採点にだけ design 側の未指定画素を足したマスクを使う。pixelmatch /
  // matchRate / diffPixelCount は既に計算済みなので、それらの意味は変わらない。
  const scoringIgnoreMask = designUnspecifiedMask
    ? mergeIgnoreMasks(ignoreMaskResult.mask, designUnspecifiedMask)
    : ignoreMaskResult.mask;
  // 採点可能画素の有無は、buildDiffReport が実際に採点する範囲 (= paddingMask の
  // content rect) で判定する。contain 合成の余白は paddingMask で採点から外れる
  // ため、余白だけが残る比較を「採点画素あり」と数えると、0 画素採点の
  // SSIM フォールバックで PASS が出てしまう。
  const hasScorablePixels = (() => {
    if (scoringIgnoreMask === undefined && paddingMask === null) return true;
    const contentLeft = paddingMask ? Math.max(0, paddingMask.left) : 0;
    const contentTop = paddingMask ? Math.max(0, paddingMask.top) : 0;
    const contentWidth = paddingMask
      ? Math.max(0, Math.min(width - paddingMask.left, paddingMask.width))
      : width;
    const contentHeight = paddingMask
      ? Math.max(0, Math.min(height - paddingMask.top, paddingMask.height))
      : height;
    for (let y = contentTop; y < contentTop + contentHeight; y += 1) {
      for (let x = contentLeft; x < contentLeft + contentWidth; x += 1) {
        if (scoringIgnoreMask?.[y * width + x] !== 1) return true;
      }
    }
    return false;
  })();

  // buildDiffReport の採点だけに使う先読みクラスタリング。矛盾マスクの塗り足し
  // (下の paintPerceptibleMask) より前の diffPixelData で計算するため、最終的に
  // 返す diffRegions とは別に持つ。使い回すと矛盾ケースで人間レビューに渡す
  // diffRegions が空になる (塗り足された画素をクラスタが一度も見ない)。
  const earlyClusterForScoring = clusterDiffRegions({
    clusterMode,
    totalPixelCount,
    diffPixelCount,
    diffPixelData,
    width,
    height,
    gridOptions,
  });

  const perceptibleMask = new Uint8Array(width * height);
  let diffReport = buildDiffReport({
    designPixels: reportDesignPixels,
    screenshotPixels: reportScreenshotPixels,
    width,
    height,
    figmaRootNode,
    figmaNodeId,
    // letterbox の余白と、比較の対象外に置いた画素を評価から外す。
    // 渡さないと余白だけで矛盾判定の比率が跳ね上がる。
    paddingMask: paddingMask ?? undefined,
    ignoreMask: scoringIgnoreMask,
    verifiedSystemUiTopInset,
    resolvedAlignment: {
      ...resolvedAlignment,
      alignment: {
        ...resolvedAlignment.alignment,
        ...(captureShift ? { captureShift } : {}),
      },
      // 一次比較で位置補正済みなので、report側は同じ画素を再移動せず採点する。
      alignedDesignPixels: reportDesignPixels,
    },
    perceptibleMask,
    // Figma ノード写像 (matchDiffRegionsToNodes) より前の素の bbox でよい。
    // 採点は座標と diffPixelCount (上限超過時の重大度順ソート用) だけを使い、
    // ノード名は使わない。
    diffRegions: earlyClusterForScoring.diffRegions.map((region) => {
      const coarseKey = coarseRegionKey(
        region.bounds.x,
        region.bounds.y,
        region.bounds.width,
        region.bounds.height,
      );
      return {
        x: region.bounds.x,
        y: region.bounds.y,
        w: region.bounds.width,
        h: region.bounds.height,
        diffPixelCount: region.diffPixelCount,
        ...(earlyClusterForScoring.coarseRegionKeys?.has(coarseKey) === true
          ? { coarseOnly: true }
          : {}),
      };
    }),
    // 残差マスクで実差分画素だけを除くための縮約。矛盾マスクの塗り足し
    // (paintPerceptibleMask) が diffPixelData を書き換える前に作る必要が
    // あるため、earlyClusterForScoring と同じタイミングでここで作る。
    diffMask:
      earlyClusterForScoring.diffRegions.length > 0
        ? buildDiffPixelMask(diffPixelData, width, height)
        : undefined,
    // 残差が発火水準に届いたときだけ AA 縁を除いて測り直すための遅延提供者。
    // pixelmatch と同じ入力・同じ閾値で作る。ずれると「本家は AA と認めたが
    // 残差は数える」画素が生まれ、ずれ許容済みの縁に残差が発火する。
    // 常に構築すると pixelmatch 1 パス分のコストが全比較に乗るため遅延にする。
    buildAntiAliasedMask: () =>
      buildAntiAliasedMaskSignal(
        designPixelsForAntiAlias ?? reportDesignPixels,
        screenshotPixelsForAntiAlias ?? reportScreenshotPixels,
        width,
        height,
        { threshold },
      ),
    localAlignmentTolerancePx: options.localAlignmentTolerancePx,
    rasterizationTolerance: options.rasterizationTolerance,
  });
  if (totalPixelCount === 0 || !hasScorablePixels) {
    const rationale =
      totalPixelCount === 0
        ? "Ignore regions cover the entire comparison canvas, so no pixels remain for a reliable verdict."
        : "Ignore regions and fully transparent design pixels leave no structural pixels for a reliable verdict.";
    diffReport = {
      ...diffReport,
      aggregateVerdict: "inconclusive",
      rationale,
      structuralAssessment: diffReport.structuralAssessment
        ? {
            ...diffReport.structuralAssessment,
            score: null,
            evaluatedPixelCount: 0,
            excludedPixelCount: width * height,
            verdict: "inconclusive",
            rationale,
          }
        : undefined,
    };
  }

  // 足した行は後段で下地色へ平坦化されるため、design の下端が余白色だと採点上は
  // 一致に見える。diffPixelCount には数えているので、その事実を判定へ引き継ぐ。
  if (screenshotBottomPaddingRows > 0) {
    let missingRowPixelCount = 0;
    for (let index = finalScreenshotHeight * width; index < width * height; index += 1) {
      if (missingRowsIgnoreMask?.[index] !== 1) missingRowPixelCount += 1;
    }
    // 不足行は verdict を反転させるときだけでなく、すでに fail / inconclusive の
    // 比較でも issue として残す。残さないと、足した行が普通の色・構造差に見えて
    // 「実装に無い行」という情報が呼び出し側へ届かない。
    if (missingRowPixelCount > 0) {
      // 白い欠落行は平坦化後の SSIM では一致に見える。全体の構造一致は、
      // 実際に撮れている採点面の割合を超えないようにする。既存の低い SSIM を
      // 二重に減点せず上限だけを設け、下端の復元を verify_fix の改善量へ反映する。
      const scorablePixelCount =
        width * height - (diffReport.structuralAssessment?.excludedPixelCount ?? 0);
      if (scorablePixelCount > 0) {
        const coverage = Math.max(0, 1 - missingRowPixelCount / scorablePixelCount);
        diffReport = {
          ...diffReport,
          regionScores: diffReport.regionScores.map((region) =>
            region.scope === "root"
              ? { ...region, structure: Math.min(region.structure, coverage) }
              : region,
          ),
        };
      }
      const missingIssue = {
        regionId: "missing-bottom-rows",
        bbox: { x: 0, y: finalScreenshotHeight, w: width, h: screenshotBottomPaddingRows },
        kind: "missing" as const,
        severity: "critical" as const,
        evidence: {
          signal: "screenshot_bottom_rows_missing",
          value: missingRowPixelCount,
          threshold: 0,
          expected: `${height}px tall content`,
          actual: `${finalScreenshotHeight}px tall screenshot`,
        },
      };
      if (diffReport.aggregateVerdict === "pass") {
        diffReport = {
          ...diffReport,
          aggregateVerdict: "fail",
          rationale: `Screenshot has no rows for the bottom ${screenshotBottomPaddingRows}px of the design (${missingRowPixelCount} pixels outside ignore regions); missing rows are counted as differences.`,
          issues: [...diffReport.issues, missingIssue],
        };
      } else {
        diffReport = { ...diffReport, issues: [...diffReport.issues, missingIssue] };
      }
    }
  }

  let maskPainted = false;
  let paintedPixelCount = 0;
  if (
    diffPixelCount === 0 &&
    (diffReport.perceptibleDiffRatio ?? 0) > PERCEPTIBLE_DIFF_CONTRADICTION_RATIO
  ) {
    paintedPixelCount = paintPerceptibleMask(diffPixelData, perceptibleMask);
    maskPainted = true;
  }

  const gridSummary = buildGridSummary(
    diffPixelData,
    width,
    height,
    diffPixelCount,
    ignoreMaskResult.mask,
  );

  // Cluster diff regions
  // - "grid": grid-based clustering (recommended for full-page screenshots)
  // - "flood": legacy 8-connectivity flood fill
  // - "auto" (default): grid for totalPixelCount ≥ AUTO_GRID_PIXEL_THRESHOLD,
  //   flood otherwise (preserves prior behaviour for component-level tests).
  // Fallback: in "auto" or "grid" mode, when the grid yields 0 regions but
  //   real diff pixels exist (e.g. thin 1-4px lines/text strokes diluted
  //   below cellDensityThreshold), fall through to flood-fill so downstream
  //   region-to-node matching and reporting still has something to attach to.
  //
  // 塗り足しが起きた回だけ計算し直す。先読みクラスタリングは重い (壁時計予算つき)
  // ため、大半を占める塗り足し無しの回まで毎回2回走らせるとその分だけ遅くなる。
  // diffPixelCount は塗り足した画素数を渡す。0 のままだと clusterDiffRegions
  // 内の flood/collapse フォールバック分岐 (どちらも diffPixelCount > 0 が条件)
  // が発火せず、grid が空を返したときに空の diffRegions のまま返ってしまう。
  const clustered = maskPainted
    ? clusterDiffRegions({
        clusterMode,
        totalPixelCount,
        diffPixelCount: paintedPixelCount,
        diffPixelData,
        width,
        height,
        gridOptions,
      })
    : earlyClusterForScoring;
  let { diffRegions } = clustered;
  const { clusterTelemetry, clusterCollapse } = clustered;

  // Match diff regions to Figma nodes if available
  if (figmaRootNode) {
    // 変換を渡さないと、ノード側は Figma canvas 座標 (x が数万になることもある)、
    // 差分領域は crop 後のスクリーンショット座標のままで突き合わせることになり、
    // 包含判定が一度も成立せずノード名が全件空で返る。
    // 倍率の基準は crop 前の正規化済み design 寸法。実パイプラインが
    // 「幅合わせ → crop」の順で処理するため、高さも幅合わせ後の値を渡す。
    // 差分領域は撮影側の座標で出るので、切り出し原点も撮影側の寸法で決める。
    // 設計側の寸法で決めると、片方だけ切り出しが成立した回に原点がずれる。
    const appliedCropOrigin = cropRegion
      ? resolveAppliedCropOrigin(cropRegion, screenshotWidth, screenshotHeight)
      : null;
    diffRegions = matchDiffRegionsToNodes(diffRegions, figmaRootNode, {
      fullScreenshotWidth: screenshotWidth,
      fullScreenshotHeight: normalizedDesignHeight,
      cropOrigin: appliedCropOrigin ?? undefined,
      // 切り出しの後にさらに縮めて貼り付けた場合は、その倍率と位置も反映する。
      // 反映しないと、その経路だけ座標がずれて違うノード名が付く。
      contentScale: wasComposited ? appliedScale : undefined,
      contentOffset: wasComposited ? compositeOffset : undefined,
    });
    clusterTelemetry.regionCount = diffRegions.length;
  }

  // Generate diff image visualization
  const diffImageBase64 = await generateDiffImage(diffPixelData, width, height);

  const suggestion = generateMatchSuggestion(matchRate);
  const contextApplicableIds = ignoreRegionResolution.applicable.map((entry) => entry.id);
  const contextIncompatibleIds = ignoreRegionResolution.incompatible.map((entry) => entry.id);
  const effectiveRegions = clipIgnoreRegions(ignoreRegions, width, height);
  const effectiveMask = ignoreMaskResult.mask ?? new Uint8Array(width * height);

  return {
    comparisonId: comparisonId ?? `cmp-${Date.now()}`,
    matchRate,
    diffPixelCount,
    subThresholdDiffPixelCount,
    totalPixelCount,
    diffRegions,
    suggestion,
    ...(totalPixelCount === 0 || !hasScorablePixels ? { status: "UNCERTAIN" as const } : {}),
    clusterTelemetry,
    clusterCollapse,
    gridSummary,
    diffReport,
    comparisonHeadline: buildComparisonHeadline(diffReport.regionScores, matchRate, {
      width,
      height,
      scoringMask: scoringIgnoreMask,
      unscoredDiffArea: diffReport.unscoredDiffArea,
      contentBounds: paddingMask
        ? { x: paddingMask.left, y: paddingMask.top, w: paddingMask.width, h: paddingMask.height }
        : undefined,
    }),
    diffImageBase64,
    // anchors 未指定の比較では結果に新しいキーを出さない。
    // スキーマは optional なので、キー自体を省略すれば従来の出力形と一致する。
    ...(anchorCheck === undefined ? {} : { anchorCheck }),
    normalization: {
      designNativeWidth: designWidth,
      designNativeHeight: designHeight,
      screenshotWidth: nativeScreenshotWidth,
      screenshotHeight: nativeScreenshotHeight,
      cropApplied: appliedCropRegion !== null,
      containResized: wasComposited,
      appliedScale,
      ...(screenshotBottomPaddingRows > 0 ? { screenshotBottomPaddingRows } : {}),
      cropRegion: nativeAppliedCropRegion ?? undefined,
      workingCropRegion: appliedCropRegion ?? undefined,
    },
    ignoreRegionResolution: {
      coordinateContext: ignoreRegionContext,
      appliedIds: contextApplicableIds,
      incompatibleIds: contextIncompatibleIds,
      legacyIds: ignoreRegionResolution.legacy.map((entry) => entry.id),
      effectiveCanvas: { width, height },
      effectiveRegions,
      maskedPixelCount,
      maskSha256: createHash("sha256").update(effectiveMask).digest("hex"),
    },
  };
}

/**
 * cropImageBuffer が実際に切り出す原点を、同じ丸めとクリップで先に求める。
 * 切り出しが成立しない場合は null を返す (画像がそのまま通るため原点は 0)。
 *
 * ノード bbox をスクリーンショット空間へ写すとき、要求値ではなく実際に
 * 適用された原点を引かないと、切り出しが無効だった回だけ座標が丸ごとずれる。
 */
export function resolveAppliedCropOrigin(
  cropRegion: CropRegion,
  imageWidth: number,
  imageHeight: number,
): { x: number; y: number } | null {
  if (
    !Number.isFinite(imageWidth) ||
    !Number.isFinite(imageHeight) ||
    imageWidth <= 0 ||
    imageHeight <= 0
  ) {
    return null;
  }

  if (
    !Number.isFinite(cropRegion.x) ||
    !Number.isFinite(cropRegion.y) ||
    !Number.isFinite(cropRegion.width) ||
    !Number.isFinite(cropRegion.height) ||
    cropRegion.width <= 0 ||
    cropRegion.height <= 0
  ) {
    return null;
  }

  const left = Math.max(0, Math.floor(cropRegion.x));
  const top = Math.max(0, Math.floor(cropRegion.y));
  const right = Math.min(imageWidth, Math.floor(cropRegion.x + cropRegion.width));
  const bottom = Math.min(imageHeight, Math.floor(cropRegion.y + cropRegion.height));

  if (left >= right || top >= bottom) {
    return null;
  }

  return { x: left, y: top };
}

export const resolveAppliedCropRegion = (
  cropRegion: CropRegion,
  imageWidth: number,
  imageHeight: number,
): CropRegion | null => {
  const origin = resolveAppliedCropOrigin(cropRegion, imageWidth, imageHeight);
  if (origin === null) return null;
  const right = Math.min(imageWidth, Math.floor(cropRegion.x + cropRegion.width));
  const bottom = Math.min(imageHeight, Math.floor(cropRegion.y + cropRegion.height));
  return {
    x: origin.x,
    y: origin.y,
    width: right - origin.x,
    height: bottom - origin.y,
  };
};

export const scaleWorkingCropToNative = (
  cropRegion: CropRegion,
  nativeWidth: number,
  nativeHeight: number,
  workingWidth: number,
  workingHeight: number,
): CropRegion => {
  if (
    !Number.isFinite(cropRegion.x) ||
    !Number.isFinite(cropRegion.y) ||
    !Number.isFinite(cropRegion.width) ||
    !Number.isFinite(cropRegion.height) ||
    cropRegion.width <= 0 ||
    cropRegion.height <= 0
  ) {
    throw new Error("Crop region must be finite with positive width and height");
  }
  if (
    !Number.isFinite(nativeWidth) ||
    !Number.isFinite(nativeHeight) ||
    !Number.isFinite(workingWidth) ||
    !Number.isFinite(workingHeight) ||
    nativeWidth <= 0 ||
    nativeHeight <= 0 ||
    workingWidth <= 0 ||
    workingHeight <= 0
  ) {
    throw new Error("Image dimensions must be finite and positive when scaling crop geometry");
  }
  const scaleX = nativeWidth / workingWidth;
  const scaleY = nativeHeight / workingHeight;
  const nativeX = Math.floor(cropRegion.x * scaleX);
  const nativeY = Math.floor(cropRegion.y * scaleY);
  return {
    x: nativeX,
    y: nativeY,
    width: Math.ceil((cropRegion.x + cropRegion.width) * scaleX) - nativeX,
    height: Math.ceil((cropRegion.y + cropRegion.height) * scaleY) - nativeY,
  };
};

/**
 * Crop image buffer using sharp
 */
async function cropImageBuffer(buffer: Buffer, cropRegion: CropRegion): Promise<Buffer> {
  const metadata = await createSharp(buffer).metadata();
  const imageWidth = metadata.width ?? 0;
  const imageHeight = metadata.height ?? 0;

  if (imageWidth <= 0 || imageHeight <= 0) {
    return buffer;
  }

  if (
    !Number.isFinite(cropRegion.x) ||
    !Number.isFinite(cropRegion.y) ||
    !Number.isFinite(cropRegion.width) ||
    !Number.isFinite(cropRegion.height) ||
    cropRegion.width <= 0 ||
    cropRegion.height <= 0
  ) {
    console.warn("Crop region is invalid; returning original image buffer.");
    return buffer;
  }

  const requestedLeft = Math.floor(cropRegion.x);
  const requestedTop = Math.floor(cropRegion.y);
  const requestedRight = Math.floor(cropRegion.x + cropRegion.width);
  const requestedBottom = Math.floor(cropRegion.y + cropRegion.height);

  const left = Math.max(0, requestedLeft);
  const top = Math.max(0, requestedTop);
  const right = Math.min(imageWidth, requestedRight);
  const bottom = Math.min(imageHeight, requestedBottom);

  if (left >= right || top >= bottom) {
    console.warn("Crop region is outside image bounds; returning original image buffer.");
    return buffer;
  }

  const width = right - left;
  const height = bottom - top;

  return createSharp(buffer)
    .extract({
      left,
      top,
      width,
      height,
    })
    .toBuffer();
}

function buildGridSummary(
  diffPixelData: Uint8ClampedArray,
  width: number,
  height: number,
  diffPixelCount: number,
  ignoreMask?: Uint8Array,
): GridSummary {
  const { rows, cols } = getGridDimensions(width, height);
  const geometries = buildGridCellGeometries(width, height, rows, cols);

  if (diffPixelCount === 0 && !ignoreMask) {
    return {
      rows,
      cols,
      cells: geometries.map(buildPerfectGridSummaryCell),
    };
  }

  const cells = geometries.map((geometry) =>
    summarizeGridCell(geometry, diffPixelData, width, ignoreMask),
  );
  return { rows, cols, cells };
}

function getGridDimensions(width: number, height: number): { rows: number; cols: number } {
  return {
    rows: Math.min(
      GRID_SUMMARY_MAX_ROWS,
      Math.max(1, Math.ceil(height / GRID_SUMMARY_TARGET_CELL_SIZE)),
    ),
    cols: Math.min(
      GRID_SUMMARY_MAX_COLS,
      Math.max(1, Math.ceil(width / GRID_SUMMARY_TARGET_CELL_SIZE)),
    ),
  };
}

function buildGridCellGeometries(
  width: number,
  height: number,
  rows: number,
  cols: number,
): GridCellGeometry[] {
  const geometries: GridCellGeometry[] = [];
  for (let row = 0; row < rows; row += 1) {
    const top = Math.floor((height * row) / rows);
    const bottom = Math.floor((height * (row + 1)) / rows);
    for (let col = 0; col < cols; col += 1) {
      const left = Math.floor((width * col) / cols);
      const right = Math.floor((width * (col + 1)) / cols);
      geometries.push({ row, col, left, top, right, bottom });
    }
  }
  return geometries;
}

function buildPerfectGridSummaryCell(geometry: GridCellGeometry): GridSummary["cells"][number] {
  return {
    row: geometry.row,
    col: geometry.col,
    x: geometry.left,
    y: geometry.top,
    width: geometry.right - geometry.left,
    height: geometry.bottom - geometry.top,
    diffPixels: 0,
    totalPixels: (geometry.right - geometry.left) * (geometry.bottom - geometry.top),
    matchRate: 100,
  };
}

function summarizeGridCell(
  geometry: GridCellGeometry,
  diffPixelData: Uint8ClampedArray,
  imageWidth: number,
  ignoreMask?: Uint8Array,
): GridSummary["cells"][number] {
  let diffPixels = 0;
  let totalPixels = 0;

  for (let y = geometry.top; y < geometry.bottom; y += 1) {
    const rowBase = y * imageWidth;
    for (let x = geometry.left; x < geometry.right; x += 1) {
      const pixelIndex = rowBase + x;
      if (ignoreMask?.[pixelIndex]) continue;
      totalPixels += 1;
      if (diffPixelData[pixelIndex * 4] > 128) {
        diffPixels += 1;
      }
    }
  }

  return {
    row: geometry.row,
    col: geometry.col,
    x: geometry.left,
    y: geometry.top,
    width: geometry.right - geometry.left,
    height: geometry.bottom - geometry.top,
    diffPixels,
    totalPixels,
    matchRate:
      totalPixels === 0
        ? 100
        : Math.round(((totalPixels - diffPixels) / totalPixels) * 100 * 100) / 100,
  };
}

function maskTransparentPaddingPixels(
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  imageWidth: number,
  imageHeight: number,
  content: PaddingMask,
): void {
  const contentRight = content.left + content.width;
  const contentBottom = content.top + content.height;

  for (let y = 0; y < imageHeight; y++) {
    for (let x = 0; x < imageWidth; x++) {
      if (x < content.left || x >= contentRight || y < content.top || y >= contentBottom) {
        const i = (y * imageWidth + x) * 4;
        if (designPixels[i + 3] === 0) {
          designPixels[i] = screenshotPixels[i];
          designPixels[i + 1] = screenshotPixels[i + 1];
          designPixels[i + 2] = screenshotPixels[i + 2];
          designPixels[i + 3] = screenshotPixels[i + 3];
        }
      }
    }
  }
}

function preserveLegacyWhitePaddingForReport(
  designPixels: Uint8ClampedArray,
  imageWidth: number,
  imageHeight: number,
  content: PaddingMask,
  // 余白を何色で埋めるか。白で固定すると、黒地の画面を比べるときに
  // 余白だけが白のまま残り、一致しているのに崩れとして数えられる。
  background: { r: number; g: number; b: number },
): void {
  const contentRight = content.left + content.width;
  const contentBottom = content.top + content.height;

  for (let y = 0; y < imageHeight; y++) {
    for (let x = 0; x < imageWidth; x++) {
      if (x < content.left || x >= contentRight || y < content.top || y >= contentBottom) {
        const i = (y * imageWidth + x) * 4;
        if (designPixels[i + 3] === 0) {
          designPixels[i] = background.r;
          designPixels[i + 1] = background.g;
          designPixels[i + 2] = background.b;
          designPixels[i + 3] = 255;
        }
      }
    }
  }
}

/**
 * Generate diff visualization image as base64 PNG
 * Highlights diff regions in red
 */
// pixelmatch の差分可視化と同じ赤で塗る。証拠の出どころが違っても、
// 人が見る色は揃えておく。
// 戻り値の塗った画素数は、矛盾ケースの再クラスタリングへ渡す diffPixelCount に使う。
// 渡さずに元の 0 のままだと、クラスタリング内部のフォールバック分岐 (flood/collapse
// のどちらも diffPixelCount > 0 を条件にしている) が発火せず、grid が空を返した
// ときに空の diffRegions のまま返ってしまう。
function paintPerceptibleMask(diffPixelData: Uint8ClampedArray, mask: Uint8Array): number {
  let paintedCount = 0;
  for (let i = 0; i < mask.length; i += 1) {
    if (mask[i] !== 1) continue;
    const offset = i * 4;
    diffPixelData[offset] = 255;
    diffPixelData[offset + 1] = 0;
    diffPixelData[offset + 2] = 0;
    diffPixelData[offset + 3] = 255;
    paintedCount += 1;
  }
  return paintedCount;
}

async function generateDiffImage(
  diffPixelData: Uint8ClampedArray,
  width: number,
  height: number,
): Promise<string> {
  // Create visualization: highlight diff pixels in red
  const visualBuffer = Buffer.alloc(width * height * 4);

  for (let i = 0; i < diffPixelData.length; i += 4) {
    if (diffPixelData[i] > 128) {
      visualBuffer[i] = 255;
      visualBuffer[i + 1] = 0;
      visualBuffer[i + 2] = 0;
      visualBuffer[i + 3] = 200;
    } else {
      visualBuffer[i] = 0;
      visualBuffer[i + 1] = 0;
      visualBuffer[i + 2] = 0;
      visualBuffer[i + 3] = 0;
    }
  }

  const pngBuffer = await createSharp(visualBuffer, {
    raw: {
      width,
      height,
      channels: 4,
    },
  })
    .png()
    .toBuffer();

  return pngBuffer.toString("base64");
}
