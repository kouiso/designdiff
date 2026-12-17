import {
  colorAt,
  countChangedPixels,
  maxChannelDelta,
  resolveRasterWindow,
} from "./glyph-edge-raster.js";
import { computeShiftTolerantHausdorff } from "./hausdorff.js";
import { computeSsimForRegion } from "./ssim.js";
import { detectHighTextureRegion } from "./texture.js";

import type { DiffBoundingBox } from "../type.js";

export interface TextureResamplingEvidence {
  classification: "texture-resampling";
  changedPixelCount: number;
  textureScore: number;
  structure: number;
  shape: number;
}

// 写真・ブラー・塗り潰し画像のような連続階調領域には支配的な bg/fg トークンが
// 無く、同一トークン証明は原理的に適用できない。同一コンテンツを別スケーラで
// リサンプルした差分は画素ごとには大きくずれる (縁の高コントラスト部で ΔE が
// 数十になる) が、縁トポロジと構造は保たれる。実害と区別する拘束:
//   1. 両側とも写真様テクスチャ (平坦な別物を描いた差分は弾く)
//   2. 平行移動済み Hausdorff が同一トポロジ範囲 (別画像・欠落を弾く)
//   3. 窓の構造が保たれる (要素の差替・消失を弾く)
// 写真片の大きさは cluster から分からない。角丸縁では大きな窓ほど平坦な
// 外背景が入って写真様判定を薄める一方、小さな断片では 24px の窓へ届かない。
// 小さい窓から順に試し、最初に3拘束が揃った文脈だけを証明に使う。
const TEXTURE_RESAMPLING_HALO_CANDIDATES = [2, 4, 6, 8, 12, 16, 24] as const;
// Sobel 統計は領域内の最大値で正規化するため、グリフ程度の小窓では
// わずかな勾配でも写真様と誤判定する。テクスチャ証明は写真が実在する
// 面積を持つ領域だけに限定する。
const MIN_RESAMPLING_WINDOW_PX = 24;
// 8px 窓でも内側 6 行・1辺十数画素の勾配標本は残る。これ未満では
// Sobel の内側が数行へ潰れて写真性を検分できない。
const MIN_SMALL_RESAMPLING_WINDOW_PX = 8;
const MIN_SMALL_WINDOW_TEXTURE = 0.8;
const MIN_RESAMPLING_STRUCTURE = 0.65;
const MAX_RESAMPLING_SHAPE = 0.25;
const RESAMPLING_SHIFT_PX = 3;
// 証明しようとしている差分画素そのものが写真の連続階調へ触れているかを見る。
// 窓の遠くに写真があるだけでは、ベタ線の幅差まで写真の滲みと誤証明する。
const LOCAL_TEXTURE_RADIUS_PX = 3;
const MIN_LOCAL_UNIQUE_COLORS = 24;
const MAX_LOCAL_DOMINANT_COLOR_RATIO = 0.35;
// 写真端の差分は、写真側と平坦側で交互に現れる。8割だと縁そのものを
// 弾き、ベタ線の幅差 (実測 1% 未満) とは十分離れない。半数以降は線幅差と
// 明確に分かれる。
const MIN_LOCAL_TEXTURE_RATIO = 0.5;
const LOCAL_CHANGE_CHANNEL_THRESHOLD = 1;

const isLocallyContinuousTone = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  centerX: number,
  centerY: number,
): boolean => {
  const counts = new Map<number, number>();
  const left = Math.max(0, centerX - LOCAL_TEXTURE_RADIUS_PX);
  const top = Math.max(0, centerY - LOCAL_TEXTURE_RADIUS_PX);
  const right = Math.min(width, centerX + LOCAL_TEXTURE_RADIUS_PX + 1);
  const bottom = Math.min(height, centerY + LOCAL_TEXTURE_RADIUS_PX + 1);
  let sampleCount = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const color = colorAt(pixels, y * width + x);
      const key = color[0] * 65536 + color[1] * 256 + color[2];
      counts.set(key, (counts.get(key) ?? 0) + 1);
      sampleCount += 1;
    }
  }
  // AA の中間色も局所だけ見ると多色に見えるが、線画では背景色や芯の色が
  // そのまま支配色として残る。連続階調写真は 7x7 の中でも画素値が細かく
  // 分かれ、一色占有率と色数の両方で線画と分かれる (designdiff#376)。
  const dominantCount = Math.max(0, ...counts.values());
  return (
    counts.size >= MIN_LOCAL_UNIQUE_COLORS &&
    dominantCount / sampleCount <= MAX_LOCAL_DOMINANT_COLOR_RATIO
  );
};

const changedPixelsAreLocallyTextured = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  ignoreMask?: Uint8Array,
): boolean => {
  const left = Math.max(0, Math.floor(bbox.x));
  const top = Math.max(0, Math.floor(bbox.y));
  const right = Math.min(width, Math.ceil(bbox.x + bbox.w));
  const bottom = Math.min(height, Math.ceil(bbox.y + bbox.h));
  let changed = 0;
  let textured = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const index = y * width + x;
      if (ignoreMask?.[index]) continue;
      if (
        maxChannelDelta(colorAt(designPixels, index), colorAt(screenshotPixels, index)) <=
        LOCAL_CHANGE_CHANNEL_THRESHOLD
      ) {
        continue;
      }
      changed += 1;
      // 写真の外縁では片側の 7x7 が平坦背景へ大きく被り、ユニーク色数が
      // 写真内部より落ちる。両側とも連続階調と要求すると写真端そのものを
      // 弾くので、少なくとも片側が連続階調なら写真由来と見る。ベタ線は
      // 両側とも少数色の再利用なので、この条件へ入らない (designdiff#376)。
      if (
        isLocallyContinuousTone(designPixels, width, height, x, y) ||
        isLocallyContinuousTone(screenshotPixels, width, height, x, y)
      ) {
        textured += 1;
      }
    }
  }
  return changed > 0 && textured / changed >= MIN_LOCAL_TEXTURE_RATIO;
};

/**
 * 同一連続階調コンテンツのリサンプル差分だけを証明する狭い分類。
 *
 * same-token-rasterization の対偶: 写真系領域では bg→fg 軸が定義できない
 * ためトークン証明は使えず、代わりに「両側写真様・縁一致・構造一致」の
 * 3拘束で同じ内容物が別スケーラで描かれただけと証明する。
 * 画素ΔEは縁シフトで大きく出るので色差の拘束には使わない。
 */
export const classifyTextureResampling = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  ignoreMask?: Uint8Array,
): TextureResamplingEvidence | undefined => {
  for (const halo of TEXTURE_RESAMPLING_HALO_CANDIDATES) {
    const window = resolveRasterWindow(width, height, bbox, halo);
    if (!window) continue;
    const windowWidth = window.right - window.left;
    const windowHeight = window.bottom - window.top;
    if (
      windowWidth < MIN_SMALL_RESAMPLING_WINDOW_PX ||
      windowHeight < MIN_SMALL_RESAMPLING_WINDOW_PX
    ) {
      continue;
    }
    const windowBbox = {
      x: window.left,
      y: window.top,
      w: windowWidth,
      h: windowHeight,
    };

    const designTexture = detectHighTextureRegion(designPixels, width, height, windowBbox);
    if (!designTexture.isPhotoLike) continue;
    // 線画窓では両側そろって写真様にならない。片側が線画と分かった時点で
    // もう片側の Sobel/色域統計は結果へ効かないので計算しない。
    const screenshotTexture = detectHighTextureRegion(screenshotPixels, width, height, windowBbox);
    if (!screenshotTexture.isPhotoLike) continue;
    // 小窓の Sobel 統計はわずかな勾配でも写真様へ寄る。24px 未満で使うのは、
    // 連続階調の占有率が強い窓だけに限り、線画の縁を写真と誤認しない。
    const smallWindow =
      windowWidth < MIN_RESAMPLING_WINDOW_PX || windowHeight < MIN_RESAMPLING_WINDOW_PX;
    if (
      smallWindow &&
      Math.min(designTexture.photoScore, screenshotTexture.photoScore) < MIN_SMALL_WINDOW_TEXTURE
    ) {
      continue;
    }

    const structure = computeSsimForRegion(
      designPixels,
      screenshotPixels,
      width,
      height,
      windowBbox,
      ignoreMask,
    );
    if (structure < MIN_RESAMPLING_STRUCTURE) continue;

    const shape = computeShiftTolerantHausdorff(
      designPixels,
      screenshotPixels,
      width,
      height,
      windowBbox,
      ignoreMask,
      RESAMPLING_SHIFT_PX,
    );
    if (shape > MAX_RESAMPLING_SHAPE) continue;

    const changedPixelCount = countChangedPixels(
      designPixels,
      screenshotPixels,
      width,
      window,
      ignoreMask,
    );
    if (changedPixelCount === 0) continue;
    if (
      !changedPixelsAreLocallyTextured(
        designPixels,
        screenshotPixels,
        width,
        height,
        bbox,
        ignoreMask,
      )
    ) {
      continue;
    }

    return {
      classification: "texture-resampling",
      changedPixelCount,
      textureScore: Math.min(designTexture.textureScore, screenshotTexture.textureScore),
      structure,
      shape,
    };
  }
  return undefined;
};
