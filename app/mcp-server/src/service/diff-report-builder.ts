import {
  DIFF_CLUSTER_REGION_ID_PREFIX,
  buildVerifiedInsetCandidates,
  classifyEdgeStraddle,
  classifyGlyphEdgeRasterization,
  classifyLocalDisplacement,
  classifySameTokenRasterizationDetailed,
  classifyTextReflow,
  classifyTextureResampling,
  compareFlatRegionColor,
  blendAlphaAndResidual,
  computeBestLocalAlignment,
  computeHausdorff,
  classifyForegroundOccupancyGeometry,
  computeMeanDeltaE2000,
  computePerceptibleDiffRatio,
  computeRegionResiduals,
  deltaE2000,
  computeSsimForRegion,
  computeWholeImageStructure,
  effectiveRegionColor,
  effectiveRegionStructure,
  GLOBAL_SHIFT_CRITICAL_THRESHOLD_PX,
  GLOBAL_SHIFT_ISSUE_THRESHOLD_PX,
  resolveAlignment,
  resolveRasterWindow,
  shiftPixels,
  PERCEPTIBLE_DELTA_E,
  srgbToLab,
  UNIMPLEMENTED_LAYOUT_SCORE,
  unionArea,
  computeVerdict,
  measureTextureGradientScore,
  type ContentOffset,
  type CropRegion,
  type DiffBoundingBox,
  type DiffReport,
  type FigmaNode,
  type RegionScore,
  type ResolvedAlignment,
} from "@figdiff/shared";

// contain-resize で生じた余白を表す矩形 (= 実コンテンツの占有範囲)。
// image-compare-service の PaddingMask と同じ意味。SSIM / 色差から
// 余白 (上下の透明帯) を除外するために content rect として受け取る。
interface PaddingMaskRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface BuildDiffReportOptions {
  designPixels: Uint8ClampedArray;
  screenshotPixels: Uint8ClampedArray;
  width: number;
  height: number;
  // 比較の対象外に置いた画素 (1 = 対象外)。矛盾判定の分母から外す。
  ignoreMask?: Uint8Array;
  // capture_device が内部 preset から確定した status bar 高さ。
  // 同じ量の下方向シフトだけを OS inset 補正として扱う。
  verifiedSystemUiTopInset?: number;
  // 一次pixelmatchが採用した位置補正。渡された場合は同じ画素を再移動しない。
  resolvedAlignment?: ResolvedAlignment;
  // 見える差のあった画素を 1 で書き込む先。人間レビューへ回すときの証拠に使う。
  perceptibleMask?: Uint8Array;
  figmaRootNode?: FigmaNode;
  figmaFileKey?: string;
  figmaNodeId?: string;
  figmaPageName?: string;
  // set_crop_region 適用時の crop 矩形 (フル幅 resize 後のスクリーンショット座標)。
  // 与えられると node→region 写像で crop 原点を減算し、スケールをフルフレーム
  // 基準で算出する。未指定なら crop 無し扱い (従来挙動)。
  cropRegion?: CropRegion;
  // crop 適用前のフルフレームのスクリーンショット寸法。crop 時のスケール算出基準。
  // cropRegion はあるが fullFrame が無い場合は、crop 後の width/height + crop 原点で
  // フルフレーム寸法を再構成する。
  fullFrame?: { width: number; height: number };
  // contain-resize の余白矩形 (content rect)。与えられると whole-frame の
  // SSIM / 色差を余白 (透明帯) を除いた content rect 内だけで計算する。
  paddingMask?: PaddingMaskRect;
  // pixelmatch の差分クラスタ。Figma ノード木が無い比較 (PNG手渡し) では
  // 局所化の唯一の手がかりがこれになる。figmaRootNode 由来の子行が無い
  // ときだけ採点単位として使う (Issue #56)。diffPixelCount は上限超過時に
  // 疑わしい順で残すための重大度シグナル。
  // coarseOnly は grid/flood が諦めた時の粗い位置タイル。連結差分クラスタでは
  // なく固定格子なので、グリフ・トークン・折り返しの証明窓としては使えない。
  diffRegions?: (DiffBoundingBox & { diffPixelCount?: number; coarseOnly?: boolean })[];
  // pixelmatch が差分と判定した画素 (1 = 差分)。diffRegions と同じ座標系。
  // 残差マスクでクラスタの bbox 全体ではなく実際の差分画素だけを除くために
  // 使う。bbox ごと除くと、枠線だけの疎なクラスタが内側の広い色ずれまで
  // 残差から消してしまう。未指定時は従来どおり bbox 全体を除く。
  diffMask?: Uint8Array;
  // 実差分画素ではなく領域ごと残差採点から外す矩形 (位置合わせが空けた縁
  // など)。diffRegions を境界帯でクリップしても、フレーム残差は空いた縁を
  // 見てしまうため、採点から外した同じ領域をここでも外す。
  residualExcludeBoxes?: DiffBoundingBox[];
  // pixelmatch が「差分ではなく AA」と判定した画素 (1 = AA) を遅延で返す
  // 提供者。残差は「pixelmatch が差分に数えなかった画素」の広い色ずれを
  // 拾う物差しなので、AA 縁 (ラスタライザ差・1-2px のずれの輪郭) を混ぜると
  // ずれとして許容済みの画素に発火する (実測 9892:8063 等 4 画面: 発火窓の
  // 大差分画素の 73-100% が AA 判定)。ただし AA 判定の走査は pixelmatch
  // 1 パス分のコストなので、窓残差が閾値に届いた (= 発射の可能性がある)
  // ときだけ呼び出す。クラスタ採点側は pixelmatch が AA を件数から外す
  // 時点で既に同じ許容を受けているため、残差だけが AA を数えると経路間で
  // 物差しが割れる。
  buildAntiAliasedMask?: () => Uint8Array;
  // 各採点領域で許容する局所平行移動の最大px。指定時だけ有効になる opt-in
  // 許容 (既定 off: 1px でも FAIL を維持する従来契約を他利用者から変えない)。
  // ラスタライザ差・丸め誤差で要素が数pxずれる環境間比較 (例: Figma 正本と
  // Flutter/Skia 実測) では、±3px までのズレを「同じ内容物の位置ずれ」と
  // みなして major/critical ではなく minor issue として残す (designdiff#230)。
  localAlignmentTolerancePx?: number;
  // same-token-rasterization 分類の証拠を合否に効かせるかの opt-in。
  // 分類自体は常に計算され証拠として残るが、既定では採点を変えない
  // (従来契約: 画素が一致しない領域は FAIL)。true にすると4拘束で証明された
  // 領域の構造・色誤差を解消済みとして採点する (designdiff#230)。
  rasterizationTolerance?: boolean;
}

const MAX_REGION_SCORE_COUNT = 24;
// 差分クラスタの採点上限。セクション行の上限 (MAX_REGION_SCORE_COUNT) と同じ
// 24 件にすると、ノード木の無い比較では 25 件目以降の実差分 (アイコンの色違い等)
// がどの行にも載らず、判定から黙って消える (designdiff#359)。上限を超えた
// クラスタは、セクション経路では救済を止め、ノード木の無い経路では PASS を止める。
const MAX_DIFF_CLUSTER_SCORE_COUNT = 200;
// フレーム残差を測る窓のスケール。モバイル画面はヘッダ・カード・フッタの
// ような横帯の積み重ねなので、帯単位の最大値を取れば帯に集中した色ずれが
// フレーム平均に薄まらない (実測 9949:23513: 画面下 1/8 の帯で ΔE≈5 の
// ずれが全体平均 1.69 に薄まり、ノード木の無い経路を素通りしていた)。
// ただし単一スケールの固定横帯だけでは、帯の境界をまたぐ薄い帯が両側に
// 分かれて薄まり、縦縞や局所ブロックは帯の面積に対して小さく薄まる
// (band-eval2 の miss として実測)。そこで行・列の帯を 3 スケール
// (1/8・1/16・1/32) で重ね、2 次元の局所性は 8×8 のセル網で拾い、
// 全窓の平均の最大値を残差とする。8 分割の行帯はフレームの分割なので、
// 帯の最大値はフレーム平均以上 = 帯化・窓化で見逃しは増えない。
// セルを 16×16 より細かくすると、clustering の連結画素数しきい値未満の
// 断片 (3x3 程度) がセル面積の1割を超えて平均を押し上げ、両経路で
// 「ノイズ」と決めている断片に発火してしまうため 8×8 までに留める。
const RESIDUAL_BAND_SCALES = [8, 16, 32] as const;
const RESIDUAL_CELL_GRIDS = [8] as const;
// 2つの採点単位 (セクション行 / クラスタ行) の判定を併合するときに厳しい側を
// 採るための順序。inconclusive は「合格を保証できない」ので pass より厳しい。
const VERDICT_SEVERITY_RANK: Record<DiffReport["aggregateVerdict"], number> = {
  pass: 0,
  inconclusive: 1,
  fail: 2,
};
const MIN_REGION_PIXEL_AREA = 64;
// 全体位置合わせが高確度の 1.5px 以上の平行移動を検出しながら、適用判断では
// 残らなかった差は、ラスタライザの縁差ではなくレイアウト差の候補である。
// 縁ストラドル証明は ±2px の縁 proximity を見るため、未解決の 2px 級移動を
// 証明で消すと drift-2px 対照が PASS に転ぶ。この場合だけ同証明を止める。
const hasUnresolvedLayoutShift = (options: BuildDiffReportOptions): boolean => {
  const alignment = options.resolvedAlignment?.alignment;
  if (!alignment || alignment.applied === true) return false;
  const magnitude = Math.hypot(alignment.translation.x, alignment.translation.y);
  return magnitude >= 1.5 && alignment.confidence >= 0.8;
};
// shape (Hausdorff, 0-1 正規化済み) が実測でこの値を明確に上回る場合のみ
// エッジの空間ズレを「実在する」と判定する。純色/輝度シフトのみの領域は
// 実測で shape=0.0000 exact、実際の平行移動/リサイズは最小でも 0.013 台
// だったため、0.005 は両者の間の安全マージン。
const GEOMETRIC_SHAPE_EPSILON = 0.005;

// ─── Translation detection ────────────────────────────────────────────────────

const buildColorDifference = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox?: DiffBoundingBox,
  ignoreMask?: Uint8Array,
): number => {
  const startX = bbox ? Math.max(0, Math.floor(bbox.x)) : 0;
  const startY = bbox ? Math.max(0, Math.floor(bbox.y)) : 0;
  const endX = bbox ? Math.min(Math.ceil(bbox.x + bbox.w), width) : width;
  const endY = bbox ? Math.min(Math.ceil(bbox.y + bbox.h), height) : height;
  return computeMeanDeltaE2000(
    designPixels,
    screenshotPixels,
    startX,
    startY,
    endX,
    endY,
    width,
    ignoreMask,
  );
};

// フレーム残差の計測窓。行・列の帯を 3 スケールで重ね、2 次元のセル網を
// 足した全窓について、マスク外画素の平均 ΔE2000 の最大値とその窓を返す。
// 窓ごとに画素を舐め直すと比較1回あたり帯+セル分の全面走査が乗り、上限サイズ
// (2400万画素) で MCP の応答時間を支配してしまう。窓の分割は画素位置だけで
// 決まるため、ΔE を1回の走査で計算し全窓へ同時に積み上げる。
// 1 画素あたりの意味は computeMeanDeltaE2000 と同じ (白への合成・両側完全
// 透明は除外) に揃え、残差だけが別の物差しにならないようにする。
const RESIDUAL_MIN_FIRING_PIXELS = 10;

const compositePixelOverWhite = (
  pixels: Uint8ClampedArray,
  offset: number,
): [number, number, number] => {
  const alpha = pixels[offset + 3] / 255;
  if (alpha === 1) return [pixels[offset], pixels[offset + 1], pixels[offset + 2]];
  const blend = (value: number): number => Math.round(value * alpha + 255 * (1 - alpha));
  return [blend(pixels[offset]), blend(pixels[offset + 1]), blend(pixels[offset + 2])];
};

const buildSectionResidualColor = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  residualMask: Uint8Array,
): number => {
  const color = buildColorDifference(
    designPixels,
    screenshotPixels,
    width,
    height,
    bbox,
    residualMask,
  );
  if (color < PERCEPTIBLE_DELTA_E) return color;
  // 小区画だけが10画素未満の断片で失格しないよう、窓残差と同じ発火件数を求める。
  // 平均が閾値未満なら再走査せず、必要件数に達したら元の平均をそのまま返す。
  let firingPixels = 0;
  const endX = Math.min(width, Math.ceil(bbox.x + bbox.w));
  const endY = Math.min(height, Math.ceil(bbox.y + bbox.h));
  for (let y = Math.max(0, Math.floor(bbox.y)); y < endY; y++) {
    for (let x = Math.max(0, Math.floor(bbox.x)); x < endX; x++) {
      const pixelIndex = y * width + x;
      if (residualMask[pixelIndex] === 1) continue;
      const offset = pixelIndex * 4;
      if (designPixels[offset + 3] === 0 && screenshotPixels[offset + 3] === 0) continue;
      if (
        designPixels[offset] === screenshotPixels[offset] &&
        designPixels[offset + 1] === screenshotPixels[offset + 1] &&
        designPixels[offset + 2] === screenshotPixels[offset + 2] &&
        designPixels[offset + 3] === screenshotPixels[offset + 3]
      ) {
        continue;
      }
      const [dr, dg, db] = compositePixelOverWhite(designPixels, offset);
      const [sr, sg, sb] = compositePixelOverWhite(screenshotPixels, offset);
      if (deltaE2000(srgbToLab(dr, dg, db), srgbToLab(sr, sg, sb)) >= PERCEPTIBLE_DELTA_E) {
        firingPixels++;
        if (firingPixels >= RESIDUAL_MIN_FIRING_PIXELS) return color;
      }
    }
  }
  return 0;
};

const computeMaxWindowResidual = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  contentBbox: DiffBoundingBox,
  residualMask: Uint8Array,
): { color: number; window: DiffBoundingBox } => {
  const startX = Math.max(0, Math.floor(contentBbox.x));
  const startY = Math.max(0, Math.floor(contentBbox.y));
  const endX = Math.min(width, Math.ceil(contentBbox.x + contentBbox.w));
  const endY = Math.min(height, Math.ceil(contentBbox.y + contentBbox.h));
  if (endX <= startX || endY <= startY) {
    return { color: 0, window: contentBbox };
  }
  // 窓の並び順: 行帯 (スケール順) → 列帯 → セル網。bboxes を先に敷き、
  // 走査では画素ごとに所属する窓 index を O(1) で引いて積み上げる。
  const windowBboxes: DiffBoundingBox[] = [];
  const splitOffset = (origin: number, length: number, scale: number, index: number): number =>
    origin + Math.floor((index * length) / scale);
  // splitOffset の境界は floor するので、その逆写像は (offset*scale)/length の
  // 素直な floor では境界画素を隣の窓へ計上する。画素 offset が属する帯は
  // 「その帯の下端 floor(i*length/scale) が offset 以下の最大 i」で、これは
  // ((offset+1)*scale - 1)/length の floor と一致する。
  const bandIndexOf = (offset: number, length: number, scale: number): number =>
    Math.min(scale - 1, Math.floor(((offset + 1) * scale - 1) / Math.max(1, length)));
  for (const scale of RESIDUAL_BAND_SCALES) {
    for (let index = 0; index < scale; index += 1) {
      const y0 = splitOffset(contentBbox.y, contentBbox.h, scale, index);
      const y1 = splitOffset(contentBbox.y, contentBbox.h, scale, index + 1);
      windowBboxes.push({ x: contentBbox.x, y: y0, w: contentBbox.w, h: y1 - y0 });
    }
  }
  const columnBandBase = windowBboxes.length;
  for (const scale of RESIDUAL_BAND_SCALES) {
    for (let index = 0; index < scale; index += 1) {
      const x0 = splitOffset(contentBbox.x, contentBbox.w, scale, index);
      const x1 = splitOffset(contentBbox.x, contentBbox.w, scale, index + 1);
      windowBboxes.push({ x: x0, y: contentBbox.y, w: x1 - x0, h: contentBbox.h });
    }
  }
  const cellGridBase = windowBboxes.length;
  for (const grid of RESIDUAL_CELL_GRIDS) {
    for (let gy = 0; gy < grid; gy += 1) {
      const y0 = splitOffset(contentBbox.y, contentBbox.h, grid, gy);
      const y1 = splitOffset(contentBbox.y, contentBbox.h, grid, gy + 1);
      for (let gx = 0; gx < grid; gx += 1) {
        const x0 = splitOffset(contentBbox.x, contentBbox.w, grid, gx);
        const x1 = splitOffset(contentBbox.x, contentBbox.w, grid, gx + 1);
        windowBboxes.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
      }
    }
  }
  const windowCount = windowBboxes.length;
  const sums = new Float64Array(windowCount);
  const counts = new Float64Array(windowCount);
  // 帯幅いっぱいの色ずれは何万画素も発火するが、クラスタ化の最小画素数に届かない
  // 高コントラストの断片 (例: 9 画素) も同じ窓平均で 2 を超えられる。ノイズ床を
  // そろえるため、発火画素がクラスタ採点の最小件数に届かない窓は合否に効かせない。
  const firingCounts = new Float64Array(windowCount);
  for (let y = startY; y < endY; y += 1) {
    for (let x = startX; x < endX; x += 1) {
      const pixelIndex = y * width + x;
      if (residualMask[pixelIndex] === 1) continue;
      const offset = pixelIndex * 4;
      const alphaDesign = designPixels[offset + 3];
      const alphaScreenshot = screenshotPixels[offset + 3];
      if (alphaDesign === 0 && alphaScreenshot === 0) continue;
      const identical =
        designPixels[offset] === screenshotPixels[offset] &&
        designPixels[offset + 1] === screenshotPixels[offset + 1] &&
        designPixels[offset + 2] === screenshotPixels[offset + 2] &&
        alphaDesign === alphaScreenshot;
      let delta = 0;
      if (!identical) {
        const [dr, dg, db] = compositePixelOverWhite(designPixels, offset);
        const [sr, sg, sb] = compositePixelOverWhite(screenshotPixels, offset);
        delta = deltaE2000(srgbToLab(dr, dg, db), srgbToLab(sr, sg, sb));
      }
      const firing = delta >= PERCEPTIBLE_DELTA_E ? 1 : 0;
      let bandBase = 0;
      for (const scale of RESIDUAL_BAND_SCALES) {
        const idx = bandBase + bandIndexOf(y - contentBbox.y, contentBbox.h, scale);
        sums[idx] += delta;
        counts[idx] += 1;
        firingCounts[idx] += firing;
        bandBase += scale;
      }
      let columnBase = columnBandBase;
      for (const scale of RESIDUAL_BAND_SCALES) {
        const idx = columnBase + bandIndexOf(x - contentBbox.x, contentBbox.w, scale);
        sums[idx] += delta;
        counts[idx] += 1;
        firingCounts[idx] += firing;
        columnBase += scale;
      }
      let cellBase = cellGridBase;
      for (const grid of RESIDUAL_CELL_GRIDS) {
        const gy = bandIndexOf(y - contentBbox.y, contentBbox.h, grid);
        const gx = bandIndexOf(x - contentBbox.x, contentBbox.w, grid);
        const idx = cellBase + gy * grid + gx;
        sums[idx] += delta;
        counts[idx] += 1;
        firingCounts[idx] += firing;
        cellBase += grid * grid;
      }
    }
  }
  let maxColor = 0;
  let maxWindow = contentBbox;
  for (let index = 0; index < windowCount; index += 1) {
    if (counts[index] === 0) continue;
    if (firingCounts[index] < RESIDUAL_MIN_FIRING_PIXELS) continue;
    const color = sums[index] / counts[index];
    if (color > maxColor) {
      maxColor = color;
      maxWindow = windowBboxes[index];
    }
  }
  return { color: maxColor, window: maxWindow };
};

// ΔE2000 は知覚距離なのでトークン1段のズレ (例 #22AA88 vs #28AA88) が閾値 2 を
// 下回り critical に上がらない。ベタ面には縁のぼかしが無いので、両側がベタ面の
// ときだけ hex を完全一致で比べれば、文字や写真を巻き込まずに拾える (#269)。
const buildFlatColorMismatch = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox?: DiffBoundingBox,
  ignoreMask?: Uint8Array,
): RegionScore["flatColorMismatch"] => {
  const comparison = compareFlatRegionColor(
    designPixels,
    screenshotPixels,
    width,
    height,
    bbox,
    ignoreMask,
  );
  if (!comparison.mismatch || !comparison.design || !comparison.screenshot) return undefined;
  return {
    designHex: comparison.design.hex,
    screenshotHex: comparison.screenshot.hex,
    maxChannelDelta: comparison.maxChannelDelta ?? 0,
  };
};

const buildGlyphEdgeRasterization = (
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: DiffBoundingBox,
  ignoreMask?: Uint8Array,
): RegionScore["glyphEdgeRasterization"] =>
  classifyGlyphEdgeRasterization(designPixels, screenshotPixels, width, height, bbox, ignoreMask);

// 局所シフトの再採点は採点が落ちる領域だけに走らせる。
// 構造は閾値内でも、1px ずれた帯のように位置ずれがそのまま色誤差になる
// 領域があるため、ΔE が critical 水準の領域も対象にする。両方とも閾値内の
// 領域でずらし評価を回すと 48 通りの SSIM/ΔE が無駄になるだけなので外す。
const buildLocalAlignment = (
  structure: number,
  color: number,
  options: BuildDiffReportOptions,
  bbox: DiffBoundingBox,
): RegionScore["localAlignment"] => {
  if ((structure >= 0.95 && color < 2) || options.localAlignmentTolerancePx === undefined) {
    return undefined;
  }
  return computeBestLocalAlignment(
    options.designPixels,
    options.screenshotPixels,
    options.width,
    options.height,
    bbox,
    options.ignoreMask,
    options.localAlignmentTolerancePx,
  );
};

// 細い領域の変位証明も採点が落ちる領域だけに走らせる。証明自体は細さと
// 窓面積で打ち切られるので、太い領域ではすぐ undefined が返る。
const buildLocalDisplacement = (
  structure: number,
  color: number,
  options: BuildDiffReportOptions,
  bbox: DiffBoundingBox,
): RegionScore["localDisplacement"] => {
  if (structure >= 0.95 && color < 2) {
    return undefined;
  }
  return classifyLocalDisplacement(
    options.designPixels,
    options.screenshotPixels,
    options.width,
    options.height,
    bbox,
    options.ignoreMask,
  );
};

// 同一トークン証明は平行移動に不変なので、rasterization_tolerance 下では
// 文字列や部品が丸ごと数pxずれても合否は PASS のまま通る。受け入れ済みの
// 実機画面でも 3-4px の局所ずれが出るため合否には混ぜないが、ずれ自体は
// 黙って消さず position issue として返す。相関ピークが低い窓は推定が
// 当てにならないので出さない。
export const CONTENT_OFFSET_REPORT_PX = 1.5;
export const CONTENT_OFFSET_MAJOR_PX = 3.5;
export const CONTENT_OFFSET_MIN_PEAK = 0.8;

// 証拠のずれ量・相関は生値で届く。閾値判定に丸めが効かない代わりに、
// 文面に埋める数値だけここで 2 桁に整える。
const formatOffsetValue = (value: number): string => `${Math.round(value * 100) / 100}`;

const buildContentOffsetIssue = (
  regionScore: RegionScore,
  offset: ContentOffset | undefined,
): DiffReport["issues"][number] | undefined => {
  // 曖昧なエイリアスは偽値を主張することになるので issue 自体を出さない。
  // 周期走査不能 (periodicityUnchecked) も同様に値を主張できないため
  // ambiguous を付けて送られてくる。証拠自体は regionScores に残る。
  if (!offset || offset.peak < CONTENT_OFFSET_MIN_PEAK || offset.ambiguous) return undefined;
  const magnitude = Math.hypot(offset.dx, offset.dy);
  if (magnitude < CONTENT_OFFSET_REPORT_PX) return undefined;
  const severity = magnitude >= CONTENT_OFFSET_MAJOR_PX ? "major" : "minor";
  // 探索端の下限は軸の符号方向に合わせる。負側は真のずれが値以下の可能性。
  const axis = (value: number, clipped?: boolean) =>
    clipped ? `${value < 0 ? "≤" : "≥"}${formatOffsetValue(value)}` : `${formatOffsetValue(value)}`;
  return {
    regionId: regionScore.regionId,
    bbox: regionScore.bbox,
    kind: "position",
    severity,
    figmaNodeId: regionScore.figmaNodeId,
    evidence: {
      signal: "same_token_content_offset",
      value: magnitude,
      threshold: severity === "major" ? CONTENT_OFFSET_MAJOR_PX : CONTENT_OFFSET_REPORT_PX,
      expected: "0px",
      actual: `content moved (${axis(offset.dx, offset.clippedX)}, ${axis(offset.dy, offset.clippedY)})px, correlation ${formatOffsetValue(offset.peak)}`,
    },
    suggestedCssFix:
      "内容物は一致していますが位置がずれています。余白・座標・行高を確認してください。",
  };
};

function buildIssues(
  regionScores: RegionScore[],
  options: BuildDiffReportOptions,
): DiffReport["issues"] {
  const issues: DiffReport["issues"] = [];
  const evidenceProvenance = {
    figmaFileKey: options.figmaFileKey,
    figmaNodeId: options.figmaNodeId,
    figmaPageName: options.figmaPageName,
  };

  for (const regionScore of regionScores) {
    const glyphEdge = regionScore.glyphEdgeRasterization;
    if (glyphEdge) {
      issues.push({
        regionId: regionScore.regionId,
        bbox: regionScore.bbox,
        kind: "color",
        severity: "minor",
        figmaNodeId: regionScore.figmaNodeId,
        evidence: {
          signal: "glyph_edge_rasterization",
          value: glyphEdge.changedPixelCount,
          threshold: 1,
          expected: `${glyphEdge.foregroundHex} on ${glyphEdge.backgroundHex}`,
          actual: `${glyphEdge.changedPixelCount} edge pixels / ${glyphEdge.sharedCorePixelCount} shared core pixels`,
          ...evidenceProvenance,
        },
        suggestedCssFix:
          "文字の不透明core形状と色トークンは一致しています。描画エンジン差の可能性がありますが、位置と寸法を確認してください。",
      });
    }
    // ベタ面どうしの hex 不一致は「塗りのトークンが違う」という離散的な事実で、
    // ΔE の連続量では表現できない。critical に上げて computeVerdict の
    // hasCriticalIssue 経路へ乗せる。
    // ただし局所シフト救済済みの領域で、整列後の位置でベタ面同色と証明された
    // 場合は「同じ帯がずれた」差分なので critical に上げない (designdiff#230)。
    // 細い線・縁が平行移動しただけと証明された領域も、整列後にトークン段差が
    // 残っていなければ同じ理由で critical に上げない (designdiff#243)。
    // 段差が残る (alignedTokenMatch=false) 場合は変位は事実でも塗り違いなので
    // critical を残す。
    const flat = regionScore.flatColorMismatch;
    const localDisplacement = regionScore.localDisplacement;
    const honorDisplacement =
      options.rasterizationTolerance === true && localDisplacement?.alignedTokenMatch === true;
    if (
      flat &&
      !regionScore.sameTokenRasterization &&
      !regionScore.rasterProofCoverage &&
      !regionScore.localAlignment?.residualFlatColorMatch &&
      !honorDisplacement
    ) {
      issues.push({
        regionId: regionScore.regionId,
        bbox: regionScore.bbox,
        kind: "color",
        severity: "critical",
        figmaNodeId: regionScore.figmaNodeId,
        evidence: {
          signal: "flat_region_color",
          value: flat.maxChannelDelta,
          threshold: 1,
          expected: flat.designHex,
          actual: flat.screenshotHex,
          ...evidenceProvenance,
        },
        suggestedCssFix: `ベタ面の塗りが ${flat.designHex} ではなく ${flat.screenshotHex} になっています。色トークンをデザイン基準に合わせてください。`,
      });
    }

    // color は唯一の severity="critical" kind で computeVerdict の
    // hasCriticalIssue 判定に直結するため、常に emit する（verdict の
    // 正しさが kind ラベルの精度より優先 — 条件付き抑制で verdict accuracy が
    // 100%→66.7%に崩れることを実測済み）。
    // ただし局所シフトで救済された領域は、ズレたまま測ったΔEが縁の非重複を
    // 色誤差として数えてしまうので、オフセット位置で測り直した値を判定に使う。
    // その位置でも残る色誤差がグリフ縁だけならラスタライザ差として minor に
    // 落とし、それ以外 (実トークン違い) は critical のまま残す。
    const localAlignment = regionScore.localAlignment;
    const effectiveColor = effectiveRegionColor(
      regionScore,
      options.rasterizationTolerance === true,
    );
    if (effectiveColor >= 2 && !localAlignment?.residualGlyphEdge) {
      issues.push({
        regionId: regionScore.regionId,
        bbox: regionScore.bbox,
        kind: "color",
        severity: "critical",
        figmaNodeId: regionScore.figmaNodeId,
        evidence: {
          signal: "delta_e_2000",
          value: effectiveColor,
          threshold: 2,
          expected: "< 2",
          actual: effectiveColor,
          ...evidenceProvenance,
        },
        suggestedCssFix: "背景色や塗り色のトークン値をデザイン基準に合わせてください。",
      });
    }

    // 救済位置までずらしても残る色差がグリフ縁のみの領域は、トークン違いではなく
    // ラスタライザ間のアンチエイリアス差。critical にはしないが、痕跡として
    // minor issue に残す (glyphEdgeRasterization の救済版)。
    if (effectiveColor >= 2 && localAlignment?.residualGlyphEdge) {
      issues.push({
        regionId: regionScore.regionId,
        bbox: regionScore.bbox,
        kind: "color",
        severity: "minor",
        figmaNodeId: regionScore.figmaNodeId,
        evidence: {
          signal: "glyph_edge_rasterization_after_alignment",
          value: effectiveColor,
          threshold: 2,
          expected: "< 2",
          actual: `ΔE ${effectiveColor.toFixed(2)} at offset (${localAlignment.dx}, ${localAlignment.dy})px`,
          ...evidenceProvenance,
        },
        suggestedCssFix:
          "文字の縁だけが描画エンジン差でずれています。色トークンは一致していますが、位置のずれを確認してください。",
      });
    }

    // 局所シフトで構造が復元できた領域は「同じ内容物が±3pxずれて描画された」
    // 状態。欠落や別コンテンツではないため major の位置/サイズ違反にはせず、
    // ずれ量を記録した minor issue として残す。
    if (localAlignment) {
      issues.push({
        regionId: regionScore.regionId,
        bbox: regionScore.bbox,
        kind: "position",
        severity: "minor",
        figmaNodeId: regionScore.figmaNodeId,
        evidence: {
          signal: "local_translation",
          value: Math.max(Math.abs(localAlignment.dx), Math.abs(localAlignment.dy)),
          threshold: 1,
          expected: "0px",
          actual: `(${localAlignment.dx}, ${localAlignment.dy})px shift, structure ${regionScore.structure.toFixed(3)} -> ${localAlignment.structure.toFixed(3)}`,
          ...evidenceProvenance,
        },
        suggestedCssFix:
          "領域内の要素が数pxずれて描画されています。余白・座標・丸めを確認してください。",
      });
    }

    // 変位証明は位置の事実なので、合否に効かせるかどうかに関わらず
    // ずれ量を position issue として残す。黙って消すと線の位置を詰める
    // 手掛かりが無くなる。
    if (localDisplacement) {
      issues.push({
        regionId: regionScore.regionId,
        bbox: regionScore.bbox,
        kind: "position",
        severity: "minor",
        figmaNodeId: regionScore.figmaNodeId,
        evidence: {
          signal: "local_displacement",
          value: Math.max(Math.abs(localDisplacement.dx), Math.abs(localDisplacement.dy)),
          threshold: 1,
          expected: "0px",
          actual: `line/edge moved (${localDisplacement.dx}, ${localDisplacement.dy})px, ΔE ${localDisplacement.unalignedDeltaE.toFixed(2)} -> ${localDisplacement.alignedDeltaE.toFixed(2)} after alignment`,
          ...evidenceProvenance,
        },
        suggestedCssFix: localDisplacement.alignedTokenMatch
          ? "同じ線・縁が数pxずれて描画されています。色トークンは一致しています。枠線の位置・余白・丸めを確認してください。"
          : "同じ線・縁が数pxずれて描画されていますが、整列後も色の段差が残っています。塗り色のトークンをデザイン基準に合わせてください。",
      });
    }

    // 採点上限から外れたクラスタは証明の有無を判定できない。セクションの
    // 広面積平均が閾値内でも、未採点の実差分を網羅救済で消してはいけない。
    if (
      regionScore.diffClusterCoverage?.unscoredCount !== undefined &&
      options.rasterizationTolerance === true
    ) {
      issues.push({
        regionId: regionScore.regionId,
        bbox: regionScore.bbox,
        kind: "color",
        severity: "critical",
        figmaNodeId: regionScore.figmaNodeId,
        evidence: {
          signal: "unscored_diff_cluster",
          value: regionScore.diffClusterCoverage.unscoredCount,
          threshold: 0,
          expected: "全差分クラスタが採点済み",
          actual: `${regionScore.diffClusterCoverage.unscoredCount} 差分クラスタが採点上限から外れている`,
          ...evidenceProvenance,
        },
        suggestedCssFix:
          "差分クラスタが多すぎて一部を採点できませんでした。差分の原因を減らすか個別に確認してください。",
      });
    }

    // セクション行が差分クラスタ網羅救済で合否から外れたとき、なぜ外れた
    // かを結果から辿れるよう診断として残す。黙って消すと、セクションの
    // 平均スコアが閾値を超えているのに critical が無い理由が分からなくなる。
    const diffClusterCoverage = regionScore.diffClusterCoverage;
    if (
      diffClusterCoverage &&
      diffClusterCoverage.unexplainedPerceptibleDiff === false &&
      diffClusterCoverage.explainedCount === diffClusterCoverage.clusterCount
    ) {
      issues.push({
        regionId: regionScore.regionId,
        bbox: regionScore.bbox,
        kind: "color",
        severity: "minor",
        figmaNodeId: regionScore.figmaNodeId,
        evidence: {
          signal: "diff_cluster_relief",
          value: diffClusterCoverage.explainedCount,
          threshold: diffClusterCoverage.clusterCount,
          expected: "セクション内の全差分クラスタが説明済み",
          actual: `${diffClusterCoverage.explainedCount}/${diffClusterCoverage.clusterCount} 差分クラスタが同一トークン・変位などの証明で説明済み`,
          ...evidenceProvenance,
        },
        suggestedCssFix:
          "セクション内の差分はすべてラスタライズ差として証明済みです。実害が無いか目視で確認してください。",
      });
    }

    // 同一トークン証明が取れた領域は、画素非一致がラスタライザ差だけで
    // 構成されていると4拘束 (bg/fgトークン・無彩色軸・インク量・トポロジ) で
    // 証明されている。実害と区別するための診断として minor で記録する。
    const sameToken = regionScore.sameTokenRasterization;
    const honorSameToken = options.rasterizationTolerance === true;
    if (sameToken) {
      issues.push({
        regionId: regionScore.regionId,
        bbox: regionScore.bbox,
        kind: "color",
        severity: "minor",
        figmaNodeId: regionScore.figmaNodeId,
        evidence: {
          signal: "same_token_rasterization",
          value: sameToken.inkCoverageDelta,
          threshold: sameToken.inkLimit,
          expected: `${sameToken.foregroundHex} on ${sameToken.backgroundHex}`,
          actual: `${sameToken.changedPixelCount} pixels on same bg->fg axis, ink delta ${(sameToken.inkCoverageDelta * 100).toFixed(1)}%`,
          ...evidenceProvenance,
        },
        suggestedCssFix:
          "前景/背景トークン・トポロジ・インク量が一致しています。ラスタライザ差の可能性が高いので実害が無いか目視で確認してください。",
      });
      const offsetIssue = buildContentOffsetIssue(regionScore, sameToken.contentOffset);
      if (offsetIssue) {
        issues.push({
          ...offsetIssue,
          evidence: { ...offsetIssue.evidence, ...evidenceProvenance },
        });
      }
    }

    // 写真系領域でリサンプル証明が取れた領域は、画素非一致が別スケーラの
    // 縁AAだけで構成されていると3拘束 (両側写真様・縁トポロジ・構造) で
    // 証明されている。実害と区別する診断として minor で記録する。
    const textureResampling = regionScore.textureResampling;
    if (textureResampling) {
      issues.push({
        regionId: regionScore.regionId,
        bbox: regionScore.bbox,
        kind: "color",
        severity: "minor",
        figmaNodeId: regionScore.figmaNodeId,
        evidence: {
          signal: "texture_resampling",
          value: textureResampling.structure,
          threshold: 0.65,
          expected: "photo-like both sides",
          actual: `${textureResampling.changedPixelCount} pixels resampled, texture ${textureResampling.textureScore.toFixed(2)}, shape ${textureResampling.shape.toFixed(2)}`,
          ...evidenceProvenance,
        },
        suggestedCssFix:
          "両側とも写真様テクスチャで縁・構造が一致しています。リサンプラ差の可能性が高いので実害が無いか目視で確認してください。",
      });
    }

    // 両側の同じ位置に強縁が並ぶ領域では、縁上の画素だけが別ラスタライザの
    // アンチエイリアス差でずれる。トークン証明とリサンプル証明の隙間に落ちる
    // 局所縁の差分を実害と区別する診断として minor で記録する (designdiff#239)。
    const edgeStraddle = regionScore.edgeStraddle;
    if (edgeStraddle) {
      issues.push({
        regionId: regionScore.regionId,
        bbox: regionScore.bbox,
        kind: "color",
        severity: "minor",
        figmaNodeId: regionScore.figmaNodeId,
        evidence: {
          signal: "edge_straddle_rasterization",
          value: edgeStraddle.straddleCoverage,
          threshold: 0.85,
          expected: `${edgeStraddle.designLowHex}..${edgeStraddle.designHighHex}`,
          actual: `${edgeStraddle.changedPixelCount} pixels straddling shared edges, endpoints ${edgeStraddle.screenshotLowHex}..${edgeStraddle.screenshotHighHex}`,
          ...evidenceProvenance,
        },
        suggestedCssFix:
          "両側の同じ位置に強い縁が並んでいて、差分画素がその縁上だけに載っています。ラスタライザのアンチエイリアス差の可能性が高いので実害が無いか目視で確認してください。",
      });
    }

    // 行折り返しの証明が取れた領域は、ブロック全体の不変量 (トークン・
    // インク量・行数・成分数) が一致している。グループの先頭だけに
    // minor を出してノイズを抑える。
    const textReflow = regionScore.textReflow;
    if (textReflow?.memberRegionIds[0] === regionScore.regionId) {
      issues.push({
        regionId: regionScore.regionId,
        bbox: regionScore.bbox,
        kind: "color",
        severity: "minor",
        figmaNodeId: regionScore.figmaNodeId,
        evidence: {
          signal: "text_block_reflow",
          value: textReflow.inkCoverageDelta,
          threshold: 0.3,
          expected: `${textReflow.foregroundHex} on ${textReflow.backgroundHex}`,
          actual: `${textReflow.designLineCount} lines, components ${textReflow.designComponentCount}/${textReflow.screenshotComponentCount}, ink delta ${(textReflow.inkCoverageDelta * 100).toFixed(1)}%`,
          ...evidenceProvenance,
        },
        suggestedCssFix:
          "テキストブロックの不変量が一致しています。折り返し位置の差は描画器の測定差の可能性が高いので実害が無いか目視で確認してください。",
      });
    }

    // 輝度勾配の閾値は色だけの変更でも輪郭集合を変えるため、Hausdorff単独で
    // 位置ずれと断定しない。前景位置と双方向の色対応が保たれる場合は幾何issueを
    // 抑え、上で生成した色issueと不合格判定は維持する。
    const hasEdgeDisplacement =
      !localAlignment &&
      !(
        honorSameToken &&
        (sameToken ||
          regionScore.rasterProofCoverage ||
          textReflow ||
          textureResampling ||
          edgeStraddle ||
          localDisplacement)
      ) &&
      regionScore.shape > GEOMETRIC_SHAPE_EPSILON &&
      classifyForegroundOccupancyGeometry(
        options.designPixels,
        options.screenshotPixels,
        options.width,
        options.height,
        regionScore.bbox,
        options.ignoreMask,
      ) === "different";

    if (
      effectiveRegionStructure(regionScore, options.rasterizationTolerance === true) < 0.95 &&
      hasEdgeDisplacement
    ) {
      issues.push({
        regionId: regionScore.regionId,
        bbox: regionScore.bbox,
        kind: "position",
        severity: "major",
        figmaNodeId: regionScore.figmaNodeId,
        evidence: {
          signal: "ssim+hausdorff",
          value: regionScore.structure,
          threshold: 0.95,
          expected: ">= 0.95",
          actual: regionScore.structure,
          ...evidenceProvenance,
        },
        suggestedCssFix: "位置ずれが大きいため、主要要素の座標と余白を見直してください。",
      });
    }

    if (regionScore.structure < 0.9 && hasEdgeDisplacement) {
      issues.push({
        regionId: regionScore.regionId,
        bbox: regionScore.bbox,
        kind: "size",
        severity: "major",
        figmaNodeId: regionScore.figmaNodeId,
        evidence: {
          signal: "ssim+hausdorff",
          value: regionScore.structure,
          threshold: 0.9,
          expected: ">= 0.9",
          actual: regionScore.structure,
          ...evidenceProvenance,
        },
        suggestedCssFix: "要素サイズやコンテナ幅・高さがデザインと一致しているか確認してください。",
      });
    }
  }

  return issues;
}

function toWholeFrameRegion(width: number, height: number): DiffBoundingBox {
  return { x: 0, y: 0, w: width, h: height };
}

const buildOutsideContentBoxes = (
  width: number,
  height: number,
  content: DiffBoundingBox,
): DiffBoundingBox[] => {
  const contentRight = content.x + content.w;
  const contentBottom = content.y + content.h;
  return [
    { x: 0, y: 0, w: content.x, h: height },
    { x: contentRight, y: 0, w: width - contentRight, h: height },
    { x: 0, y: 0, w: width, h: content.y },
    { x: 0, y: contentBottom, w: width, h: height - contentBottom },
  ].filter((box) => box.w > 0 && box.h > 0);
};

/**
 * whole-frame の SSIM / 色差を計算する対象矩形を返す。
 * contain-resize の余白 (上下の透明帯) は比較対象でないため、paddingMask が
 * あればその content rect を、無ければフレーム全体を返す。これにより letterbox
 * 余白や padding 由来の偽の構造差で whole-frame SSIM が不当に下がるのを防ぐ。
 */
function toContentRegion(
  width: number,
  height: number,
  paddingMask?: PaddingMaskRect,
): DiffBoundingBox {
  if (!paddingMask) {
    return toWholeFrameRegion(width, height);
  }
  return {
    x: Math.max(0, paddingMask.left),
    y: Math.max(0, paddingMask.top),
    w: Math.max(0, Math.min(width - paddingMask.left, paddingMask.width)),
    h: Math.max(0, Math.min(height - paddingMask.top, paddingMask.height)),
  };
}

/**
 * crop 適用前のフルフレーム寸法を解決する。
 * fullFrame があればそれを使い、無ければ crop 後寸法 + crop 原点から再構成する。
 */
function resolveFullFrame(
  width: number,
  height: number,
  cropRegion: CropRegion | undefined,
  fullFrame: { width: number; height: number } | undefined,
): { width: number; height: number } {
  if (fullFrame) {
    return fullFrame;
  }
  if (cropRegion) {
    // crop 後の width/height は crop 矩形の幅/高さに一致する想定。crop 原点を
    // 足し戻すことでフルフレームの「最低限」の寸法を推定する (右/下の余りは
    // 不明なため crop 矩形の右/下端までを採用する)。
    return {
      width: Math.max(width, cropRegion.x + cropRegion.width),
      height: Math.max(height, cropRegion.y + cropRegion.height),
    };
  }
  return { width, height };
}

function toScreenshotBbox(
  child: FigmaNode,
  root: FigmaNode,
  width: number,
  height: number,
  fullFrame: { width: number; height: number },
  cropRegion?: CropRegion,
): DiffBoundingBox | null {
  const childBox = child.absoluteBoundingBox;
  const rootBox = root.absoluteBoundingBox;
  if (!childBox || !rootBox || rootBox.width <= 0 || rootBox.height <= 0) {
    return null;
  }

  // crop 適用前のフルフレーム寸法でスケールを決める。crop 後の width/height を
  // 使うとスケールが変わって node 写像が縮尺ずれするため、フル寸法を基準にする。
  const scale = Math.min(fullFrame.width / rootBox.width, fullFrame.height / rootBox.height);
  const renderedWidth = rootBox.width * scale;
  const offsetX = (fullFrame.width - renderedWidth) / 2;
  const offsetY = 0;
  // crop 原点を減算して crop 後スクリーンショット座標に揃える。
  const cropX = cropRegion?.x ?? 0;
  const cropY = cropRegion?.y ?? 0;
  const x = offsetX + (childBox.x - rootBox.x) * scale - cropX;
  const y = offsetY + (childBox.y - rootBox.y) * scale - cropY;
  const w = childBox.width * scale;
  const h = childBox.height * scale;

  return {
    x: Math.max(0, Math.min(width, Math.round(x))),
    y: Math.max(0, Math.min(height, Math.round(y))),
    w: Math.max(
      0,
      Math.min(width, Math.round(x + w)) - Math.max(0, Math.min(width, Math.round(x))),
    ),
    h: Math.max(
      0,
      Math.min(height, Math.round(y + h)) - Math.max(0, Math.min(height, Math.round(y))),
    ),
  };
}

// diffRegions のクラスタ bbox 内で実際に差分だった画素の割合 (0..1]。
// 輪郭クリップ (clipToAlignedCanvas) は diffPixelCount を減らさずに bbox だけ
// 縮めるので、clip 済みのクラスタでは 1 を超え得る。シグナルとしての意味を
// 保つため 1 で切る。diffPixelCount を持たない呼び出しでは「不明」と「密度 0」を
// 混ぜないよう undefined を返す。
const computeDiffPixelDensity = (
  bbox: DiffBoundingBox & { diffPixelCount?: number },
): number | undefined => {
  const area = bbox.w * bbox.h;
  if (bbox.diffPixelCount === undefined || area <= 0) {
    return undefined;
  }
  return Math.min(1, bbox.diffPixelCount / area);
};

// クラスタ行が rasterization_tolerance 下の合格水準を満たすか。
// sameToken / localDisplacement 等の証明が付くか、証明が無くても構造・色
// とも閾値内かのどちらか。セクション行の救済判定にだけ使う。
const isDiffClusterExplained = (cluster: RegionScore): boolean =>
  effectiveRegionStructure(cluster, true) >= 0.95 && effectiveRegionColor(cluster, true) < 2;

// 2つの bbox が重なるか。セクション行の救済証拠を数える両側 (採点クラスタと
// 上限外れクラスタ) で同じ判定を使うため、共通化する。
const boxesIntersect = (cluster: DiffBoundingBox, bbox: DiffBoundingBox): boolean =>
  cluster.x < bbox.x + bbox.w &&
  bbox.x < cluster.x + cluster.w &&
  cluster.y < bbox.y + bbox.h &&
  bbox.y < cluster.y + cluster.h;

// セクション bbox と重なる差分クラスタの内訳。重なりが 1 件も無いセクションは
// undefined を返し、救済にも診断にも使わない。閾値未満の広範な色ずれは
// クラスタを作らないため、クラスタ 0 件を「説明済み」と数えると誤 PASS になる。
const buildDiffClusterCoverage = (
  bbox: DiffBoundingBox,
  clusters: readonly RegionScore[],
  unscoredClusters: readonly DiffBoundingBox[],
): RegionScore["diffClusterCoverage"] | undefined => {
  const intersecting = clusters.filter((cluster) => boxesIntersect(cluster.bbox, bbox));
  const intersectingUnscored = unscoredClusters.filter((cluster) => boxesIntersect(cluster, bbox));
  if (intersecting.length + intersectingUnscored.length === 0) {
    return undefined;
  }
  return {
    // 上限で採点から外れたクラスタは説明済みとは数えない。未採点クラスタを
    // 網羅判定から落とすと、真の差分を抱えたセクションまで救済してしまう。
    clusterCount: intersecting.length + intersectingUnscored.length,
    explainedCount: intersecting.filter(isDiffClusterExplained).length,
    ...(intersectingUnscored.length > 0 ? { unscoredCount: intersectingUnscored.length } : {}),
  };
};

// 採点・未採点を問わず差分クラスタの画素を ignoreMask に足したマスク。
// クラスタの内側はクラスタ行が既に測っているので、残差 (クラスタ外の色差)
// を測るときはその画素を数えない。1 枚を全セクションとフレームで共有する。
// diffMask があるときは bbox 内の実差分画素だけを除く。枠線だけのような
// 疎なクラスタは bbox が内側の広い未変化画素を含み、bbox ごと除くと
// そこに広がる色ずれが残差からもクラスタ行の証明からもこぼれるため。
const buildResidualMask = (
  width: number,
  height: number,
  ignoreMask: Uint8Array | undefined,
  clusterBoxes: readonly DiffBoundingBox[],
  diffMask: Uint8Array | undefined,
  fullyExcludedBoxes?: readonly DiffBoundingBox[],
): Uint8Array => {
  const pixelCount = width * height;
  if (ignoreMask !== undefined && ignoreMask.length !== pixelCount) {
    throw new Error(
      `buildResidualMask: ignoreMask must cover every pixel (got ${ignoreMask.length}, expected ${pixelCount})`,
    );
  }
  if (diffMask !== undefined && diffMask.length !== pixelCount) {
    throw new Error(
      `buildResidualMask: diffMask must cover every pixel (got ${diffMask.length}, expected ${pixelCount})`,
    );
  }
  const mask = ignoreMask ? Uint8Array.from(ignoreMask) : new Uint8Array(pixelCount);
  // 位置合わせが空けた縁のように、実差分画素ではなく領域そのものを残差から外す
  // 箱は diffMask の有無に関わらず全面をマスクする。
  if (fullyExcludedBoxes !== undefined) {
    for (const box of fullyExcludedBoxes) {
      const startX = Math.max(0, Math.floor(box.x));
      const endX = Math.min(width, Math.ceil(box.x + box.w));
      const startY = Math.max(0, Math.floor(box.y));
      const endY = Math.min(height, Math.ceil(box.y + box.h));
      if (endX <= startX) continue;
      for (let y = startY; y < endY; y += 1) {
        mask.fill(1, y * width + startX, y * width + endX);
      }
    }
  }
  for (const box of clusterBoxes) {
    const startX = Math.max(0, Math.floor(box.x));
    const endX = Math.min(width, Math.ceil(box.x + box.w));
    const startY = Math.max(0, Math.floor(box.y));
    const endY = Math.min(height, Math.ceil(box.y + box.h));
    if (endX <= startX) continue;
    for (let y = startY; y < endY; y += 1) {
      const rowStart = y * width + startX;
      const rowEnd = y * width + endX;
      if (diffMask === undefined) {
        mask.fill(1, rowStart, rowEnd);
        continue;
      }
      for (let index = rowStart; index < rowEnd; index += 1) {
        if (diffMask[index] === 1) {
          mask[index] = 1;
        }
      }
    }
  }
  return mask;
};

const shouldScoreDiffClusters = (
  options: BuildDiffReportOptions,
  hasChildRegions: boolean,
): boolean =>
  (options.diffRegions?.length ?? 0) > 0 &&
  (!hasChildRegions || options.rasterizationTolerance === true);

interface RegionScoreBuild {
  regionScores: RegionScore[];
  // ノード木の無い比較で採点上限から外れたクラスタ数。セクション行がある比較は
  // セクションが全画素を覆うので 0 のまま。
  unscoredClusterCountWithoutSections: number;
  // 上限から外れたクラスタの枠。見出しの構造一致率が、測っていない差分面を一致に数えないために使う。
  unscoredDiffBoxes: readonly DiffBoundingBox[];
  // セクション行がある比較でも採点した差分クラスタ行。セクションの広面積平均に
  // 薄まらないよう、クラスタ単体の critical はノード木の無い比較と同じく合否に効かせる。
  sectionDiffClusters: RegionScore[];
  // クラスタ外の画素だけで測ったフレーム残差 (帯・セル窓ごとの平均 ΔE2000
  // の最大値)。セクション行の残差と同じ物差しで、クラスタを作らない広い
  // 色ずれを拾う。セクション行やクラスタの有無に関わらず必ず測る。
  frameResidualColor?: number;
  // frameResidualColor を出した窓 (帯またはセル) の bbox。issue の指し先に使う。
  frameResidualBand?: DiffBoundingBox;
}

const parseHexColor = (hex: string): [number, number, number] | undefined => {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!match) return undefined;
  const value = Number.parseInt(match[1], 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
};

const rgbDistanceSquared = (first: readonly number[], second: readonly number[]): number => {
  const dr = first[0] - second[0];
  const dg = first[1] - second[1];
  const db = first[2] - second[2];
  return dr * dr + dg * dg + db * db;
};

const colorOnProofAxis = (
  color: readonly number[],
  background: readonly number[],
  foreground: readonly number[],
): boolean => {
  const projection = blendAlphaAndResidual(color, background, foreground);
  return projection.residual <= 16 && projection.alpha >= -0.05 && projection.alpha <= 1.2;
};

// multi-token 証明は支配色族ごとの形状を検分するが、窓内の全色を検分する
// わけではない。隣接クラスタへ広げるのは、その差分画素の両端が検分済み
// 色族の bg→fg 軸へ全部載る場合だけに限る。第三者の色やトークン置換を
// 証明済み扱いで残差から外さないための関門。
const clusterUsesMultiTokenProofFamilies = (
  cluster: RegionScore,
  proof: NonNullable<RegionScore["sameTokenRasterization"]>,
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  diffMask?: Uint8Array,
): boolean => {
  const families = proof.multiToken?.families;
  const designBackground = parseHexColor(proof.backgroundHex);
  const screenshotBackground = parseHexColor(proof.screenshotBackgroundHex ?? proof.backgroundHex);
  if (
    families === undefined ||
    families.length === 0 ||
    designBackground === undefined ||
    screenshotBackground === undefined
  ) {
    return false;
  }
  const parsedFamilies = families
    .map((family) => {
      const design = parseHexColor(family.designHex);
      const screenshot = parseHexColor(family.screenshotHex);
      return design === undefined || screenshot === undefined ? undefined : { design, screenshot };
    })
    .filter(
      (
        family,
      ): family is { design: [number, number, number]; screenshot: [number, number, number] } =>
        family !== undefined,
    );
  if (parsedFamilies.length !== families.length) return false;
  const startX = Math.max(0, Math.floor(cluster.bbox.x));
  const startY = Math.max(0, Math.floor(cluster.bbox.y));
  const endX = Math.min(width, Math.ceil(cluster.bbox.x + cluster.bbox.w));
  const endY = Math.min(height, Math.ceil(cluster.bbox.y + cluster.bbox.h));
  for (let y = startY; y < endY; y++) {
    for (let x = startX; x < endX; x++) {
      const index = y * width + x;
      const designColor = [
        designPixels[index * 4],
        designPixels[index * 4 + 1],
        designPixels[index * 4 + 2],
      ];
      const screenshotColor = [
        screenshotPixels[index * 4],
        screenshotPixels[index * 4 + 1],
        screenshotPixels[index * 4 + 2],
      ];
      if (diffMask?.[index] !== 1 && rgbDistanceSquared(designColor, screenshotColor) <= 3) {
        continue;
      }
      const explained = parsedFamilies.some(
        (family) =>
          colorOnProofAxis(designColor, designBackground, family.design) &&
          colorOnProofAxis(screenshotColor, screenshotBackground, family.screenshot),
      );
      if (!explained) return false;
    }
  }
  return true;
};

const buildRegionScores = (options: BuildDiffReportOptions): RegionScoreBuild => {
  const suppressEdgeStraddle = hasUnresolvedLayoutShift(options);
  const {
    designPixels,
    screenshotPixels,
    width,
    height,
    ignoreMask,
    diffMask,
    figmaRootNode,
    cropRegion,
    paddingMask,
  } = options;
  const childRegions: RegionScore[] = [];
  const unscoredDiffClusters: DiffBoundingBox[] = [];
  const fullFrame = resolveFullFrame(width, height, cropRegion, options.fullFrame);

  const getTextureScore = (bbox: DiffBoundingBox): number => {
    try {
      return measureTextureGradientScore(screenshotPixels, width, height, bbox);
    } catch {
      return 0;
    }
  };

  if (figmaRootNode) {
    const scoreableChildren = figmaRootNode.children
      // 非表示のバリアントは画面に出ないので、評価対象にすると
      // 実装が正しくても差分として残り続ける。
      .filter((child: FigmaNode) => child.visible !== false)
      .map((child: FigmaNode) => {
        const bbox = toScreenshotBbox(child, figmaRootNode, width, height, fullFrame, cropRegion);
        if (!bbox || bbox.w === 0 || bbox.h === 0) {
          return null;
        }

        return { child, bbox };
      })
      .filter((section): section is { child: FigmaNode; bbox: DiffBoundingBox } => section !== null)
      .filter((section) => section.bbox.w * section.bbox.h >= MIN_REGION_PIXEL_AREA);

    // 同じ位置・同じ大きさの子が複数あると、同じ範囲の領域が重複して並ぶ。
    // 受け取る側には、直す場所がその数だけあるように見える。1件へまとめる。
    const allSectionAnchors = mergeEqualBoxSiblings(scoreableChildren).sort((a, b) => {
      if (a.bbox.y !== b.bbox.y) {
        return a.bbox.y - b.bbox.y;
      }

      return b.bbox.w * b.bbox.h - a.bbox.w * a.bbox.h;
    });

    const sectionAnchors = selectAnchorsForScoring(allSectionAnchors);

    for (const [index, section] of sectionAnchors.entries()) {
      const nextSection = sectionAnchors[index + 1];
      const bbox: DiffBoundingBox = {
        x: section.bbox.x,
        y: section.bbox.y,
        w: section.bbox.w,
        h: Math.max(
          section.bbox.h,
          nextSection ? nextSection.bbox.y - section.bbox.y : height - section.bbox.y,
        ),
      };

      if (bbox.w === 0 || bbox.h === 0) {
        continue;
      }

      const structure = computeSsimForRegion(
        designPixels,
        screenshotPixels,
        width,
        height,
        bbox,
        ignoreMask,
      );
      const color = buildColorDifference(
        designPixels,
        screenshotPixels,
        width,
        height,
        bbox,
        ignoreMask,
      );
      const localAlignment = buildLocalAlignment(structure, color, options, bbox);
      const shape = computeHausdorff(
        designPixels,
        screenshotPixels,
        width,
        height,
        bbox,
        ignoreMask,
      );
      // weight 置換は same-token / texture の狭い証明より先に検分する。
      // 証明と置換検分は同じ窓走査へ乗るため、ここで二回分類すると
      // セクション数だけ走査が倍になり coverage job を時間切れへ追い込む。
      const rasterClassification = classifySameTokenRasterizationDetailed(
        designPixels,
        screenshotPixels,
        width,
        height,
        bbox,
        shape,
        ignoreMask,
        options.rasterizationTolerance === true,
      );
      const fontWeightSubstitution =
        options.rasterizationTolerance === true && rasterClassification.fontWeightSubstitution;
      const sameToken = fontWeightSubstitution ? undefined : rasterClassification.evidence;
      // トークン証明が通らなかった領域だけテクスチャ証明を試す。
      // 同一トークン証明がある領域で二重分類すると診断が読みにくい。
      const textureResampling =
        sameToken || fontWeightSubstitution
          ? undefined
          : classifyTextureResampling(
              designPixels,
              screenshotPixels,
              width,
              height,
              bbox,
              ignoreMask,
            );

      childRegions.push({
        regionId: section.child.id,
        bbox,
        figmaNodeId: section.child.id,
        overlappingNodeIds: section.overlappingNodeIds,
        structure,
        color,
        flatColorMismatch: buildFlatColorMismatch(
          designPixels,
          screenshotPixels,
          width,
          height,
          bbox,
          ignoreMask,
        ),
        glyphEdgeRasterization: buildGlyphEdgeRasterization(
          designPixels,
          screenshotPixels,
          width,
          height,
          bbox,
          ignoreMask,
        ),
        sameTokenRasterization: sameToken,
        fontWeightSubstitution: fontWeightSubstitution || undefined,
        textureResampling,
        // 平坦背景でも写真領域全体でもない局所縁 (グリフ縁・角丸縁) の
        // 差分は両証明の前提に乗らないため、縁ストラドル証明を最後に試す。
        // weight 置換では両側の縁位置がほぼ同じでも stroke 幅だけが増える。
        // 縁ストラドルはその幾何差を AA 差と誤認するため、推定器が発火した
        // 窓では救済へ回さない。
        edgeStraddle:
          sameToken === undefined &&
          textureResampling === undefined &&
          !suppressEdgeStraddle &&
          !fontWeightSubstitution
            ? classifyEdgeStraddle(designPixels, screenshotPixels, width, height, bbox, ignoreMask)
            : undefined,
        shape,
        layout: UNIMPLEMENTED_LAYOUT_SCORE,
        textureScore: getTextureScore(bbox),
        localAlignment,
        localDisplacement: buildLocalDisplacement(structure, color, options, bbox),
      });
    }
  }

  // Figma ノード木が無い比較では childRegions が作れず、面積重み付き平均が
  // whole-frame 1行だけになる。局所差分が面積比で薄まって合否を通り抜ける
  // (Issue #56)。pixelmatch の差分クラスタは局所化を既に正しく行えているため、
  // これを採点単位に転用する。ノード木がある比較でも、rasterization_tolerance
  // が指定されたときは、セクション行 (bbox を次兄弟まで引き伸ばした広い採点
  // 単位) の差分がクラスタ側の証明で説明済みかを測るために同じ分類を使う。
  // tolerance 未指定のセクション経路では従来どおり計算しない。
  const diffClusterRegions: RegionScore[] = [];
  const coarseOnlyRegionIds = new Set<string>();
  if (shouldScoreDiffClusters(options, childRegions.length > 0)) {
    // pixelmatch のクラスタリング (clusterDiffPixels 系) が既に自前の連結画素数
    // 閾値でノイズを除いている。子ノード用の MIN_REGION_PIXEL_AREA (64px^2) を
    // ここでも適用すると、1x40 の細い欠落のような正当な小面積差分まで捨てて
    // whole-frame 平均へフォールバックし、#56 と同じ薄まりが再発する。
    const scoreableClusters = (options.diffRegions ?? []).filter(
      (bbox) => bbox.w > 0 && bbox.h > 0,
    );
    // 上限超過時は先頭から均等間引きせず、diffPixelCount が大きい (=疑わしい)
    // 順に残す。均等間引きだと本命のクラスタがたまたま非採用インデックスに
    // 落ちて丸ごと見逃され、他の採用クラスタのせいで whole-frame fallback も
    // 効かなくなり、誤 PASS が再発する。
    const selectedClusters = [...scoreableClusters]
      .sort((a, b) => (b.diffPixelCount ?? 0) - (a.diffPixelCount ?? 0))
      .slice(0, MAX_DIFF_CLUSTER_SCORE_COUNT);
    const selectedClusterSet = new Set(selectedClusters);
    for (const cluster of scoreableClusters) {
      if (!selectedClusterSet.has(cluster)) {
        // rasterization tolerance の比較では、上限から外れた小さなクラスタも
        // 同一トークン証明の有無だけは検分する。証明済みの AA/被覆差まで
        // 「未採点なので pass を保証できない」へ倒すと、許容を明示した比較で
        // 正しい画面が永遠に inconclusive になる。証明できないクラスタは
        // 従来どおり未採点として pass を止める (designdiff#376)。
        const intersectsScoredChild = childRegions.some(
          (region) =>
            cluster.x < region.bbox.x + region.bbox.w &&
            cluster.x + cluster.w > region.bbox.x &&
            cluster.y < region.bbox.y + region.bbox.h &&
            cluster.y + cluster.h > region.bbox.y,
        );
        // セクション内の未採点クラスタは、そのセクションの網羅判定が
        // 「測れていない」と見るべき情報なので、ここで個別証明して消さない。
        // ノード行の外に残った断片だけを証明する (designdiff#376)。
        if (
          options.rasterizationTolerance === true &&
          !intersectsScoredChild &&
          cluster.coarseOnly !== true
        ) {
          const shape = computeHausdorff(
            designPixels,
            screenshotPixels,
            width,
            height,
            cluster,
            ignoreMask,
          );
          const rasterClassification = classifySameTokenRasterizationDetailed(
            designPixels,
            screenshotPixels,
            width,
            height,
            cluster,
            shape,
            ignoreMask,
            true,
          );
          const fontWeightSubstitution = rasterClassification.fontWeightSubstitution;
          const sameToken = fontWeightSubstitution ? undefined : rasterClassification.evidence;
          if (sameToken !== undefined) continue;
          // 行の進行量差で端のグリフ片だけが上限外へ残ると、単独の小窓では
          // 同じ文字列の証拠が作れない。テキストブロック側の不変量まで確かめて、
          // それでも説明できない断片だけを未採点として残す。
          if (
            !fontWeightSubstitution &&
            classifyTextReflow(
              designPixels,
              screenshotPixels,
              width,
              height,
              cluster,
              ignoreMask,
            ) !== undefined
          ) {
            continue;
          }
        }
        unscoredDiffClusters.push(cluster);
      }
    }

    for (const bbox of selectedClusters) {
      // ソート後の index を ID にすると、2 回の比較で重大度の順位が入れ替わった
      // だけで同じ物理領域の regionId が変わる。self-critique (package/shared/
      // src/self-critique.ts) は regionId で前回スコアと結びつけて改善/悪化を
      // 判定するため、順位由来の ID は誤った回帰検出を招く。座標由来の安定した
      // ID にする。x,y だけだと、同じ左上原点で大きさだけ違う別クラスタ
      // (入れ子/重なる形状) が衝突するため w,h も含める。
      const structure = computeSsimForRegion(
        designPixels,
        screenshotPixels,
        width,
        height,
        bbox,
        ignoreMask,
      );
      const color = buildColorDifference(
        designPixels,
        screenshotPixels,
        width,
        height,
        bbox,
        ignoreMask,
      );
      const localAlignment = buildLocalAlignment(structure, color, options, bbox);
      const shape = computeHausdorff(
        designPixels,
        screenshotPixels,
        width,
        height,
        bbox,
        ignoreMask,
      );
      // weight 置換は same-token / texture の狭い証明より先に検分する。
      // 証明と置換検分は同じ窓走査へ乗るため、ここで二回分類すると
      // セクション数だけ走査が倍になり coverage job を時間切れへ追い込む。
      // 粗い位置タイルは差分の実縁があっても字形やトークンの境を表さない。
      // そこへ詳細証明を掛けると、無関係な内容を含む大窓ほど走査だけが増える。
      const coarseOnly = bbox.coarseOnly === true;
      const rasterClassification = coarseOnly
        ? { evidence: undefined, fontWeightSubstitution: false }
        : classifySameTokenRasterizationDetailed(
            designPixels,
            screenshotPixels,
            width,
            height,
            bbox,
            shape,
            ignoreMask,
            options.rasterizationTolerance === true,
          );
      const fontWeightSubstitution =
        options.rasterizationTolerance === true && rasterClassification.fontWeightSubstitution;
      const sameToken = fontWeightSubstitution ? undefined : rasterClassification.evidence;
      const textureResampling =
        coarseOnly || sameToken || fontWeightSubstitution
          ? undefined
          : classifyTextureResampling(
              designPixels,
              screenshotPixels,
              width,
              height,
              bbox,
              ignoreMask,
            );
      const regionId = `${DIFF_CLUSTER_REGION_ID_PREFIX}${bbox.x}-${bbox.y}-${bbox.w}-${bbox.h}`;
      if (coarseOnly) coarseOnlyRegionIds.add(regionId);
      diffClusterRegions.push({
        regionId,
        // diffPixelCount/coarseOnly は採点と証明対象の切り分けだけに使う内部メタ。
        // schema に無い key まで regionScores へ漏らすと、利用者が未定義の契約へ依存する。
        bbox: { x: bbox.x, y: bbox.y, w: bbox.w, h: bbox.h },
        // 1px 枠線の色違いのような疎なクラスタは、bbox 内の未変化画素に
        // 平均系の採点 (color / structure) が薄まる (Issue #58)。採点値は
        // 変えず、薄まり具合を読む側が判断できるよう密度だけを残す。
        diffPixelDensity: computeDiffPixelDensity(bbox),
        structure,
        color,
        flatColorMismatch: buildFlatColorMismatch(
          designPixels,
          screenshotPixels,
          width,
          height,
          bbox,
          ignoreMask,
        ),
        glyphEdgeRasterization: coarseOnly
          ? undefined
          : buildGlyphEdgeRasterization(
              designPixels,
              screenshotPixels,
              width,
              height,
              bbox,
              ignoreMask,
            ),
        sameTokenRasterization: sameToken,
        fontWeightSubstitution: fontWeightSubstitution || undefined,
        textureResampling,
        edgeStraddle:
          coarseOnly ||
          sameToken !== undefined ||
          textureResampling !== undefined ||
          suppressEdgeStraddle ||
          fontWeightSubstitution
            ? undefined
            : classifyEdgeStraddle(designPixels, screenshotPixels, width, height, bbox, ignoreMask),
        shape,
        layout: UNIMPLEMENTED_LAYOUT_SCORE,
        textureScore: getTextureScore(bbox),
        localAlignment,
        localDisplacement: buildLocalDisplacement(structure, color, options, bbox),
      });
    }
  }

  // 行折り返しで別 cluster に散った差分を、テキストブロック単位でまとめて
  // 再分類する。同一トークン分類を通らなかった差分だけが対象 — 同一文字列が
  // 行をまたいで移動すると、cluster 単位ではグリフが欠落/追加した形に見えるが、
  // ブロック全体ではインク量・成分数・行数が保存される (designdiff#230)。
  // 証拠は常に付け、採点への反映は rasterization_tolerance 側で制御する。
  // 粗い位置タイルは全面へ隙間なく並ぶため、近接結合へ入れると画面全体が
  // 1つの偽テキストブロックになる。座標ヒントとしては残し、折り返し証明からは外す。
  applyTextReflowClassification(
    diffClusterRegions,
    designPixels,
    screenshotPixels,
    width,
    height,
    ignoreMask,
    coarseOnlyRegionIds,
  );

  // strict/thin-stroke の same-token 証明は、halo まで広げた窓内の全差分を
  // 共通背景と色軸で検分している。証明窓に完全に入る小さな隣接クラスタを
  // 別物として critical へ戻すと、同じ画素を証明済みと未証明の両方に数える。
  // multi-token は支配色族ごとに検分するため、その色族の軸へ載る差分だけへ
  // 伝播する。全幅区切り線と孤立形状は窓内の全差分を見ないので伝播しない。
  const strictProofClusters = diffClusterRegions.filter((cluster) => {
    const proof = cluster.sameTokenRasterization;
    return (
      proof?.proofHalo !== undefined &&
      proof.horizontalRule !== true &&
      proof.shapeComponent === undefined &&
      (proof.thinStroke !== undefined || proof.inkCoverageDelta <= proof.inkLimit)
    );
  });
  for (const cluster of diffClusterRegions) {
    if (cluster.sameTokenRasterization !== undefined) continue;
    const source = strictProofClusters.find((candidate) => {
      if (candidate.regionId === cluster.regionId) return false;
      const proof = candidate.sameTokenRasterization;
      const halo = proof?.proofHalo ?? 0;
      const left = candidate.bbox.x - halo;
      const top = candidate.bbox.y - halo;
      const right = candidate.bbox.x + candidate.bbox.w + halo;
      const bottom = candidate.bbox.y + candidate.bbox.h + halo;
      if (
        cluster.bbox.x < left ||
        cluster.bbox.y < top ||
        cluster.bbox.x + cluster.bbox.w > right ||
        cluster.bbox.y + cluster.bbox.h > bottom
      ) {
        return false;
      }
      return (
        proof?.multiToken === undefined ||
        clusterUsesMultiTokenProofFamilies(
          cluster,
          proof,
          designPixels,
          screenshotPixels,
          width,
          height,
          diffMask,
        )
      );
    });
    if (source) {
      cluster.rasterProofCoverage = {
        sourceRegionId: source.regionId,
        proofHalo: source.sameTokenRasterization?.proofHalo ?? 0,
      };
    }
  }

  // クラスタ外の残差は、セクション経路でもノード木の無い経路でも同じ物差し
  // (クラスタ bbox を除いた領域の平均 ΔE2000 が critical 閾値 2 以上か) で測る。
  // 画素 1 つでも知覚差があれば救済を止める方式は、Figma と実装のレンダラ差
  // (AA 縁・影のぼかし) がほぼ全セクションに残るため、ノード木の有無で同じ画素
  // の合否が割れていた。クラスタを作らない広い色ずれは平均に出るので、この
  // 物差しで拾える。clustering の連結画素数しきい値未満の断片は、ノード木の
  // 無い経路と同じくノイズとして扱う。
  // クラスタが0件でも残差は必ず測る。クラスタを作らない (pixelmatch 閾値
  // 未満の) 帯状の色ずれだけが存在する画面でマスク自体を作らないと、
  // そのずれはどの採点にも乗らず無計測のまま合格する (band-eval2 の
  // 無関係diffなし変種 10 件が全て見逃しになった原因)。
  // ノード木があり rasterization_tolerance が無い比較はクラスタを採点しないため、
  // 採点クラスタが空になる。そのまま残差を測ると pixelmatch が拾った実差分が
  // 「クラスタの外側」に混ざるので、素の差分領域を除外対象に足す。diffMask があれば
  // bbox 内の実差分画素だけが除かれ、背景の色ずれは引き続き測られる。
  const unscoredRawBoxes = shouldScoreDiffClusters(options, childRegions.length > 0)
    ? []
    : (options.diffRegions ?? []).filter((bbox) => bbox.w > 0 && bbox.h > 0);
  // 採点上限から外れたクラスタは残差マスクに入れない。一度も測っていない画素を
  // 「測定済み」として残差から除くと、未カバー部の実差分がどの行にも残差にも
  // 載らず PASS が出る。残差側に見せておけば、それが実差分なら残差が発火する。
  const clusterBoxes = [
    ...diffClusterRegions.map((cluster) => {
      const proof = cluster.sameTokenRasterization;
      const proofHalo = proof?.proofHalo;
      if (
        proofHalo === undefined ||
        proof?.multiToken !== undefined ||
        proof?.horizontalRule === true ||
        proof?.shapeComponent !== undefined
      ) {
        return cluster.bbox;
      }
      // strict/thin-stroke 証明は cluster 周囲の窓まで共通背景・同一軸を検分している。
      // その画素を cluster 外残差へ再計上すると、許容した被覆差の片側だけが
      // 広い色ずれに見えて二重に失格する。multi-token・水平線・孤立形状は
      // 窓内の全画素を検分しないので、証明対象のクラスタだけを残差から外す。
      const proofWindow = resolveRasterWindow(width, height, cluster.bbox, proofHalo);
      if (proofWindow === undefined) return cluster.bbox;
      return {
        x: proofWindow.left,
        y: proofWindow.top,
        w: proofWindow.right - proofWindow.left,
        h: proofWindow.bottom - proofWindow.top,
      };
    }),
    ...unscoredRawBoxes,
  ];
  const residualMask = buildResidualMask(
    width,
    height,
    ignoreMask,
    clusterBoxes,
    diffMask,
    options.residualExcludeBoxes,
  );
  // 1px 未満の平行移動は translation_offset 側で fail にしない。残差も
  // 同じ位置へ重ねて測らないと、許容したずれの縁差が residual_color_drift
  // として二重に FAIL を作る。色置換や欠落は重ねても色が違うので残る。
  // ただし buildRegionScores へ渡る designPixels は、alignmentApplied=true の回では
  // 既に alignedDesignPixels へ入れ替わっている。ここで再度 shift すると逆方向へ
  // 二重にずれ、同一内容の 1px drift まで fail へ戻る。
  let residualDesignPixels = designPixels;
  const residualTranslation = options.resolvedAlignment?.alignment.translation;
  if (
    options.rasterizationTolerance === true &&
    options.resolvedAlignment?.alignment.applied !== true &&
    residualTranslation !== undefined &&
    (options.resolvedAlignment?.alignment.confidence ?? 0) >= 0.8 &&
    Math.hypot(residualTranslation.x, residualTranslation.y) > 0 &&
    Math.hypot(residualTranslation.x, residualTranslation.y) < 2
  ) {
    residualDesignPixels = shiftPixels(
      designPixels,
      width,
      height,
      residualTranslation.x,
      residualTranslation.y,
    );
    // shiftPixels が空けた端の帯は比較不能なので残差の母数に入れない。
    if (residualTranslation.x > 0) {
      for (let y = 0; y < height; y += 1) {
        residualMask.fill(1, y * width, y * width + residualTranslation.x);
      }
    } else if (residualTranslation.x < 0) {
      for (let y = 0; y < height; y += 1) {
        residualMask.fill(1, y * width + width + residualTranslation.x, (y + 1) * width);
      }
    }
    if (residualTranslation.y > 0) {
      residualMask.fill(1, 0, residualTranslation.y * width);
    } else if (residualTranslation.y < 0) {
      residualMask.fill(1, (height + residualTranslation.y) * width, height * width);
    }
  }

  const wholeFrameBbox = toWholeFrameRegion(width, height);
  // letterbox 余白を含めると SSIM / 色差が不当に悪化するため、content rect 内で評価する。
  const contentBbox = toContentRegion(width, height, paddingMask);

  // クラスタの外側は、セクション行の有無に関わらずフレーム全体で測る。
  // セクション経路で子が画面を覆わない (部分幅の子・兄弟間の隙間) と、
  // 背景の色ずれがどのセクション行にも乗らず、ノード木の無い経路だけが
  // residual_color_drift で失格して同じ画素の合否が経路で割れる。
  // root 行は子の行があると合否から外れるため、クラスタの外側を別途測ら
  // ないと、クラスタを作らない広い色ずれが合否に一切届かない。
  //
  // フレーム全体の1平均だと、帯状に集中した色ずれが面積で薄まる
  // (画面下 1/8 の帯で ΔE≈5 の背景ずれがあっても全体平均は 2 未満に落ち、
  // セクション経路ではたまたま帯にかかった細いセクション行だけが失格する
  // = 実測 9949:23513)。窓の形に依存せず拾うため、行・列の帯 (3 スケール)
  // とセル網 (2 スケール) の全窓で最大値を取る。全面に均一なずれはどの窓
  // でも同じ値に出るため、窓の増加で見逃しは増えない (8 分割行帯がフレーム
  // の分割なので、窓の最大値はフレーム平均以上になる)。
  let frameResidual = computeMaxWindowResidual(
    residualDesignPixels,
    screenshotPixels,
    width,
    height,
    contentBbox,
    residualMask,
  );

  // セクション行の救済証拠をここで後付けする。textReflow による再分類が
  // 確定してからでないと、クラスタが説明済みかを数えられないため。
  // tolerance 未指定の比較では cluster 分類自体を走らせていないので、
  // childRegions に証拠は付かず、採点は従来契約のまま変わらない。
  const applySectionCoverage = (): void => {
    for (const section of childRegions) {
      const coverage = buildDiffClusterCoverage(
        section.bbox,
        diffClusterRegions,
        unscoredDiffClusters,
      );
      if (coverage === undefined) continue;
      if (
        coverage.explainedCount !== coverage.clusterCount ||
        options.rasterizationTolerance !== true
      ) {
        section.diffClusterCoverage = coverage;
        continue;
      }
      const residualColor = buildSectionResidualColor(
        residualDesignPixels,
        screenshotPixels,
        width,
        height,
        section.bbox,
        residualMask,
      );
      section.diffClusterCoverage = {
        ...coverage,
        residualColor,
        unexplainedPerceptibleDiff: residualColor >= PERCEPTIBLE_DELTA_E,
      };
    }
  };

  // 窓残差かセクション残差のどちらかが発火水準に届いたときだけ、AA 縁を除いて
  // 測り直す。どちらにも届かない比較では画素を除いても値は下がるだけなので
  // 走査は不要で、届いた比較では AA 縁 (ずれとして許容済みの輪郭) を除かないと
  // ずれ許容の裏口から同じ画素に再発火する (実測 9705:6069 / 9804:4204 /
  // 9810:3055 / 9892:8063)。セクションだけが AA 縁で発火する場合も同じ物差しで
  // 測り直し、窓とセクションで判定が割れないようにする。
  applySectionCoverage();
  const sectionResidualFires = childRegions.some(
    (section) => (section.diffClusterCoverage?.residualColor ?? 0) >= PERCEPTIBLE_DELTA_E,
  );
  if (
    (frameResidual.color >= PERCEPTIBLE_DELTA_E || sectionResidualFires) &&
    options.buildAntiAliasedMask !== undefined
  ) {
    const antiAliasedMask = options.buildAntiAliasedMask();
    if (antiAliasedMask.some((value) => value === 1)) {
      // AA 画素を外すだけなら既存マスクへの OR で足りる。上限サイズでは新規
      // 24MB 確保が既存マスク・AA マスクと同時に生きて 3 倍のピークになるため、
      // 追加確保なしに in-place で畳む。
      for (let index = 0; index < residualMask.length; index += 1) {
        if (antiAliasedMask[index] === 1) {
          residualMask[index] = 1;
        }
      }
      frameResidual = computeMaxWindowResidual(
        residualDesignPixels,
        screenshotPixels,
        width,
        height,
        contentBbox,
        residualMask,
      );
      applySectionCoverage();
    }
  }
  const frameResidualColor = frameResidual.color;

  // 比較対象そのものの行。子の行があっても必ず1件持たせる。
  // 単一ノードを比べたとき、子の行しか無いと「対象ノードが見つからない」で
  // verify_fix が落ち、局所的な修正を自分で確かめられなくなる。
  // 集計では scope: "root" を外すので、重み付けと見出しの値は変わらない。
  //
  // 遅延で作る。子が無い経路では下の fallback が同じ計算をやり直すため、
  // 先に作ると画素を舐める処理が丸ごと二重になる。
  const buildRootRegion = (): RegionScore => ({
    regionId: "whole-frame",
    scope: "root",
    bbox: wholeFrameBbox,
    structure: computeSsimForRegion(
      designPixels,
      screenshotPixels,
      width,
      height,
      contentBbox,
      ignoreMask,
    ),
    color: buildColorDifference(
      designPixels,
      screenshotPixels,
      width,
      height,
      paddingMask ? contentBbox : undefined,
      ignoreMask,
    ),
    flatColorMismatch: buildFlatColorMismatch(
      designPixels,
      screenshotPixels,
      width,
      height,
      contentBbox,
      ignoreMask,
    ),
    glyphEdgeRasterization: buildGlyphEdgeRasterization(
      designPixels,
      screenshotPixels,
      width,
      height,
      contentBbox,
      ignoreMask,
    ),
    shape: computeHausdorff(designPixels, screenshotPixels, width, height, contentBbox, ignoreMask),
    layout: UNIMPLEMENTED_LAYOUT_SCORE,
    textureScore: getTextureScore(wholeFrameBbox),
    // 比較元のノードIDが解決できない検体でも、この行を名前で引けるようにする。
    // 引けないと、対象そのものを指定した検証がその経路だけ通らない。
    figmaNodeId: options.figmaNodeId ?? figmaRootNode?.id,
  });

  if (childRegions.length > 0) {
    return {
      regionScores: [...childRegions, buildRootRegion()],
      unscoredClusterCountWithoutSections: 0,
      unscoredDiffBoxes: [],
      sectionDiffClusters: diffClusterRegions,
      frameResidualColor,
      frameResidualBand: frameResidual.window,
    };
  }

  if (diffClusterRegions.length > 0) {
    return {
      regionScores: [...diffClusterRegions, buildRootRegion()],
      unscoredClusterCountWithoutSections: unscoredDiffClusters.length,
      unscoredDiffBoxes: unscoredDiffClusters,
      sectionDiffClusters: [],
      frameResidualColor,
      frameResidualBand: frameResidual.window,
    };
  }

  return {
    regionScores: [buildRootRegion()],
    unscoredClusterCountWithoutSections: 0,
    unscoredDiffBoxes: [],
    sectionDiffClusters: [],
    frameResidualColor,
    frameResidualBand: frameResidual.window,
  };
};

// 同一行内の cluster はグリフ片ごとに水平方向へ分かれ、行同士は行間の
// 隙間で縦に分かれる。どちらの方向も「同じテキストブロック内の近接差分」
// として結合する距離の上限 (行間 ~10px・語間 ~30px の実測から)。
const REFLOW_MERGE_VERTICAL_GAP = 14;
const REFLOW_MERGE_HORIZONTAL_GAP = 30;

const intervalsOverlap = (a1: number, a2: number, b1: number, b2: number): boolean =>
  a1 < b2 && b1 < a2;

const applyTextReflowClassification = (
  regions: RegionScore[],
  designPixels: Uint8ClampedArray,
  screenshotPixels: Uint8ClampedArray,
  width: number,
  height: number,
  ignoreMask?: Uint8Array,
  coarseOnlyRegionIds: ReadonlySet<string> = new Set(),
): void => {
  const allCandidates = regions
    .filter(
      (region) =>
        region.sameTokenRasterization === undefined &&
        region.fontWeightSubstitution !== true &&
        !coarseOnlyRegionIds.has(region.regionId),
    )
    .sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x);

  // キャレットは行内グリフ片とは別に、細い縦棒同士だけを先に対応付ける。
  // 行全体の union で色を見ると入力枠の横線まで dominant になり、左右の
  // キャレット位置を特定できない。
  const caretMembers = new Set<RegionScore>();
  const caretLike = allCandidates.filter((region) => region.bbox.w <= 3 && region.bbox.h >= 8);
  const caretGroups: RegionScore[][] = [];
  for (const region of caretLike) {
    const current = caretGroups.at(-1);
    const previous = current?.at(-1);
    const joins =
      current !== undefined &&
      previous !== undefined &&
      intervalsOverlap(
        region.bbox.y,
        region.bbox.y + region.bbox.h,
        previous.bbox.y,
        previous.bbox.y + previous.bbox.h,
      ) &&
      region.bbox.x - (previous.bbox.x + previous.bbox.w) <= REFLOW_MERGE_HORIZONTAL_GAP;
    if (joins && current !== undefined) {
      current.push(region);
    } else {
      caretGroups.push([region]);
    }
  }
  for (const group of caretGroups) {
    if (group.length < 2) continue;
    const union = {
      x: Math.min(...group.map((region) => region.bbox.x)),
      y: Math.min(...group.map((region) => region.bbox.y)),
      w:
        Math.max(...group.map((region) => region.bbox.x + region.bbox.w)) -
        Math.min(...group.map((region) => region.bbox.x)),
      h:
        Math.max(...group.map((region) => region.bbox.y + region.bbox.h)) -
        Math.min(...group.map((region) => region.bbox.y)),
    };
    const evidence = classifyTextReflow(
      designPixels,
      screenshotPixels,
      width,
      height,
      union,
      ignoreMask,
    );
    if (!evidence) continue;
    const memberIds = group.map((region) => region.regionId);
    for (const region of group) {
      region.textReflow = { ...evidence, memberRegionIds: memberIds };
      caretMembers.add(region);
    }
  }

  const candidates = allCandidates.filter((region) => !caretMembers.has(region));
  const groups: RegionScore[][] = [];
  let groupBottom = -1;
  let groupRight = -1;
  let groupLeft = -1;
  let groupTop = -1;
  for (const region of candidates) {
    const top = region.bbox.y;
    const bottom = region.bbox.y + region.bbox.h;
    const left = region.bbox.x;
    const right = region.bbox.x + region.bbox.w;
    const current = groups.at(-1);
    const joins =
      current !== undefined &&
      ((top - groupBottom <= REFLOW_MERGE_VERTICAL_GAP &&
        intervalsOverlap(left, right, groupLeft, groupRight)) ||
        (intervalsOverlap(top, bottom, groupTop, groupBottom) &&
          Math.max(0, Math.max(left, groupLeft) - Math.min(right, groupRight)) <=
            REFLOW_MERGE_HORIZONTAL_GAP));
    if (!joins || current === undefined) {
      groups.push([region]);
      groupTop = top;
      groupBottom = bottom;
      groupLeft = left;
      groupRight = right;
      continue;
    }
    current.push(region);
    groupTop = Math.min(groupTop, top);
    groupBottom = Math.max(groupBottom, bottom);
    groupLeft = Math.min(groupLeft, left);
    groupRight = Math.max(groupRight, right);
  }
  for (const group of groups) {
    const union = {
      x: Math.min(...group.map((region) => region.bbox.x)),
      y: Math.min(...group.map((region) => region.bbox.y)),
      w:
        Math.max(...group.map((region) => region.bbox.x + region.bbox.w)) -
        Math.min(...group.map((region) => region.bbox.x)),
      h:
        Math.max(...group.map((region) => region.bbox.y + region.bbox.h)) -
        Math.min(...group.map((region) => region.bbox.y)),
    };
    const evidence = classifyTextReflow(
      designPixels,
      screenshotPixels,
      width,
      height,
      union,
      ignoreMask,
    );
    if (evidence) {
      const memberIds = group.map((region) => region.regionId);
      for (const region of group) {
        region.textReflow = { ...evidence, memberRegionIds: memberIds };
      }
      continue;
    }
    // グループ全体ではアイコンや区切り線が混ざってインク保存の拘束を
    // 通らないことがある。個々のクラスタでも周囲 halo を含めた窓で
    // インク量・行数・成分数が保存されるなら、その窓は独立に検分済みなので、
    // グループ全体が成立しないことだけを理由に差し戻さない。
    for (const region of group) {
      const localEvidence = classifyTextReflow(
        designPixels,
        screenshotPixels,
        width,
        height,
        region.bbox,
        ignoreMask,
      );
      if (!localEvidence) continue;
      region.textReflow = { ...localEvidence, memberRegionIds: [region.regionId] };
    }
  }
};

interface SectionAnchor {
  child: FigmaNode;
  bbox: DiffBoundingBox;
  overlappingNodeIds?: string[];
}

const boxKey = (bbox: DiffBoundingBox): string => `${bbox.x},${bbox.y},${bbox.w},${bbox.h}`;

/**
 * 同じ矩形の兄弟を1件へまとめ、隠れた側のIDを手前の1件へ集める。
 *
 * 一度だけ全体を走って矩形ごとの並びを作り、そこから引き当てる。走査のたびに
 * 配列を頭から探すと子の数の2乗に比例し、層が数千ある画面で比較が目に見えて遅くなる。
 */
function mergeEqualBoxSiblings(
  sections: readonly { child: FigmaNode; bbox: DiffBoundingBox }[],
): SectionAnchor[] {
  const membersByBox = new Map<string, { child: FigmaNode; bbox: DiffBoundingBox }[]>();
  for (const section of sections) {
    const key = boxKey(section.bbox);
    const members = membersByBox.get(key);
    if (members) {
      members.push(section);
    } else {
      membersByBox.set(key, [section]);
    }
  }

  const merged: SectionAnchor[] = [];
  for (const members of membersByBox.values()) {
    // Figma は後に並ぶ子ほど手前に描くので、いちばん手前は最後の1枚。
    // ただし半透明や部分的な塗りだと下の層も見えているので、IDは残す。
    const front = members[members.length - 1];
    merged.push(
      members.length === 1
        ? front
        : {
            ...front,
            overlappingNodeIds: members.slice(0, -1).map((member) => member.child.id),
          },
    );
  }

  return merged;
}

function selectAnchorsForScoring<T>(anchors: readonly T[]): T[] {
  if (anchors.length <= MAX_REGION_SCORE_COUNT) {
    return [...anchors];
  }

  // MCP の stdout は JSON-RPC 専用。診断行は stderr 側へ出す。
  console.warn(
    `[diff-report] regionScores capped from ${anchors.length} to ${MAX_REGION_SCORE_COUNT}`,
  );

  return Array.from({ length: MAX_REGION_SCORE_COUNT }, (_, index) => {
    const sourceIndex = Math.round((index * (anchors.length - 1)) / (MAX_REGION_SCORE_COUNT - 1));
    return anchors[sourceIndex];
  });
}

// Figma exportと実機撮影の描画差はおおむね2 working px未満に収まるため、
// それ未満は表示しつつ非ブロッキングとし、2px以上は実レイアウトずれとして
// criticalにする。computeVerdictの共通判定経路へ乗せるため、ここでseverityを
// 上げる。補正がずれを隠すと検出できないため、補正後もこの判定を適用する。

export function buildDiffReport(options: BuildDiffReportOptions): DiffReport {
  const { designPixels, screenshotPixels, width, height, paddingMask } = options;

  const expectedLength = width * height * 4;
  if (designPixels.length < expectedLength || screenshotPixels.length < expectedLength) {
    throw new Error(
      `Pixel buffer too small for ${width}x${height}: design=${designPixels.length}, screenshot=${screenshotPixels.length}, expected>=${expectedLength}`,
    );
  }

  const verifiedSystemUiTopInset = options.verifiedSystemUiTopInset;
  // preset 値だけを孤立候補にすると、実際は 1px 違う回でも最善値に見えてしまう。
  // 両隣も測り、preset と完全一致した回だけを後段で system UI 補正と認める。
  const effectiveResolvedAlignment =
    options.resolvedAlignment ??
    resolveAlignment(
      designPixels,
      screenshotPixels,
      width,
      height,
      options.ignoreMask,
      buildVerifiedInsetCandidates(verifiedSystemUiTopInset),
    );
  const { alignment, alignedDesignPixels, applied: alignmentApplied } = effectiveResolvedAlignment;
  const { x: dx, y: dy } = alignment.translation;

  // diffRegions は補正後 (alignedDesignPixels 基準) の pixelmatch 座標系。
  // 補正が適用されると、alignedDesignPixels は境界からのはみ出し分を透明/RGB0で
  // 埋めるため (shiftPixels)、その空き縁と撮影側コンテンツとの差がずれの
  // 「影」として差分クラスタに残る。この影は全体の translation_offset 課題
  // として既に報告されるため、局所採点では二重計上しないよう境界帯を除く。
  // 補正がかかった回に diffRegions を丸ごと無効化すると、シフトと局所差分が
  // 同時に起きたケースで #56 の誤 PASS がそのまま復活するため、はみ出しの
  // 影響を受ける境界帯のクラスタだけを除外し、それ以外はそのまま採点する。
  // shiftPixels (srcX = x - dx) は dx>0 なら左端、dx<0 なら右端だけを空にする
  // (y/dy も同様)。4辺に同じマージンをかけると、ずれが片方向にしか無いのに
  // 無関係な反対側の辺まで除外して局所差分を見逃す。軸・符号ごとに独立させる。
  const leftMargin = alignmentApplied && dx > 0 ? dx : 0;
  const rightMargin = alignmentApplied && dx < 0 ? -dx : 0;
  const topMargin = alignmentApplied && dy > 0 ? dy : 0;
  const bottomMargin = alignmentApplied && dy < 0 ? -dy : 0;
  // 境界帯に「触れた」だけで丸ごと除外すると、有効な内側の面積が大半を占める
  // クラスタまで捨ててしまい、単独クラスタなら fallback で whole-frame 平均へ
  // 薄まり、他のクラスタが残る場合は root 行ごと除外される。どちらの経路も
  // 局所差分の見逃しにつながるため、除外ではなく有効矩形へクリップする。
  const clipToAlignedCanvas = (
    bbox: DiffBoundingBox & { diffPixelCount?: number },
  ): (DiffBoundingBox & { diffPixelCount?: number }) | null => {
    const x = Math.max(bbox.x, leftMargin);
    const y = Math.max(bbox.y, topMargin);
    const right = Math.min(bbox.x + bbox.w, width - rightMargin);
    const bottom = Math.min(bbox.y + bbox.h, height - bottomMargin);
    const w = right - x;
    const h = bottom - y;
    if (w <= 0 || h <= 0) {
      return null;
    }
    return { ...bbox, x, y, w, h };
  };
  // 位置補正が採用された回は、空き縁 (shiftPixels が透明で埋めた帯) 側の
  // クラスタ bbox はクリップして採点から外す。フレーム残差も同じ帯を
  // 計測すると「補正で外した画素」を別窓で拾い直してしまうため、同じ帯を
  // 残差の除外箱として渡す。
  const alignedOptions = {
    ...options,
    designPixels: alignedDesignPixels,
    screenshotPixels,
    // buildDiffReport 内部で推定した平行移動でも、未適用の大移動を
    // edge-straddle 抑制の判定へ見せる。外部指定があるときは同じ値をそのまま渡す。
    resolvedAlignment: effectiveResolvedAlignment,
    diffRegions: options.diffRegions
      ?.map((bbox) => clipToAlignedCanvas(bbox))
      .filter((bbox): bbox is DiffBoundingBox & { diffPixelCount?: number } => bbox !== null),
    residualExcludeBoxes: [
      ...(leftMargin > 0 ? [{ x: 0, y: 0, w: leftMargin, h: height }] : []),
      ...(rightMargin > 0 ? [{ x: width - rightMargin, y: 0, w: rightMargin, h: height }] : []),
      ...(topMargin > 0 ? [{ x: 0, y: 0, w: width, h: topMargin }] : []),
      ...(bottomMargin > 0 ? [{ x: 0, y: height - bottomMargin, w: width, h: bottomMargin }] : []),
    ],
  };
  const {
    regionScores,
    unscoredClusterCountWithoutSections,
    sectionDiffClusters,
    frameResidualColor,
    frameResidualBand,
    unscoredDiffBoxes,
  } = buildRegionScores(alignedOptions);
  // 行の id と画素を regionScores と揃える。揃えないと、どの行の採点が全体の
  // 位置合わせでどれだけ説明できたかを突き合わせられない。適用した平行移動を
  // 渡し、設計を動かして空いた縁の帯 (平行移動で説明済みの差) を数えさせない。
  // whole-frame の採点は content rect だけを見る。位置残差も同じ範囲にしないと、
  // contain-resize の比較対象外の余白だけで合格が fail へ倒れる。
  const positionalContent = toContentRegion(width, height, paddingMask);
  const positionalResidualMask = paddingMask
    ? buildResidualMask(
        width,
        height,
        options.ignoreMask,
        [],
        undefined,
        buildOutsideContentBoxes(width, height, positionalContent),
      )
    : options.ignoreMask;
  const reportAlignment = {
    ...alignment,
    regionResiduals: computeRegionResiduals(
      alignedDesignPixels,
      screenshotPixels,
      width,
      height,
      regionScores,
      positionalResidualMask,
      alignmentApplied ? alignment.translation : undefined,
    ),
  };

  // 比較対象そのものの行は子と範囲が重なる。合否を決める不具合をここから作ると、
  // 子が全部合格でも背景の色差だけで不合格へ倒れる。集計と同じ行だけを使う。
  const issueRegions = regionScores.filter((score) => score.scope !== "root");
  const issues = buildIssues(issueRegions.length > 0 ? issueRegions : regionScores, alignedOptions);
  // セクション行がある比較でも、クラスタ単体で critical になる差分はノード木の
  // 無い比較と同じく合否に効かせる。セクションの広面積平均に任せると、省略記号の
  // 欠落のような小さな実差分が面積で薄まり、同じ画素なのに経路で合否が割れる。
  // minor/major はセクション行の issue と重複するので、合否に効く critical だけ足す。
  const sectionDiffClusterIssues =
    sectionDiffClusters.length > 0 ? buildIssues(sectionDiffClusters, alignedOptions) : [];
  issues.push(...sectionDiffClusterIssues.filter((issue) => issue.severity === "critical"));
  if (frameResidualColor !== undefined && frameResidualColor >= PERCEPTIBLE_DELTA_E) {
    issues.push({
      // root 行 ("whole-frame") とは別の ID にする。root 行は子が全て合格の
      // とき合否から外れる契約があり、残差の issue はその行の判定ではなく
      // 独立した計測なので、混ざると「比較対象そのものの行が他の判断へ
      // 漏れない」契約を破る。
      regionId: "frame-residual",
      // 残差が閾値を超えた窓 (帯またはセル) を指す。局所的なずれを
      // フレーム全体の bbox で報告すると、直す側がずれの位置を絞れない。
      bbox: frameResidualBand ?? toContentRegion(width, height, paddingMask),
      kind: "color",
      severity: "critical",
      figmaNodeId: options.figmaNodeId,
      evidence: {
        signal: "residual_color_drift",
        value: frameResidualColor,
        threshold: PERCEPTIBLE_DELTA_E,
        expected: `< ${PERCEPTIBLE_DELTA_E}`,
        actual: frameResidualColor,
        figmaFileKey: options.figmaFileKey,
        figmaNodeId: options.figmaNodeId,
        figmaPageName: options.figmaPageName,
      },
      suggestedCssFix:
        "差分クラスタの外側に画面全体へ広がる色ずれがあります。背景色や塗りのトークン値をデザイン基準に合わせてください。",
    });
  }

  // 位置合わせを適用できても、ページ全体のスクロールや配置ずれを
  // 撮影由来の補正として隠してはならない。補正自体は残差改善が足りず
  // 見送られても、高確度の大移動は実配置差として残す。2px以上はcriticalへ上げ、
  // 2px未満は可視の非ブロッキング記録にする。capture_deviceの検証済み
  // presetと完全一致する下方向だけは実装差分として扱わない。
  const shiftMagnitude = Math.sqrt(dx * dx + dy * dy);
  const isVerifiedSystemUiShift =
    dx === 0 && verifiedSystemUiTopInset !== undefined && dy === verifiedSystemUiTopInset;
  if (
    (alignmentApplied || alignment.confidence >= 0.8) &&
    shiftMagnitude >= GLOBAL_SHIFT_ISSUE_THRESHOLD_PX &&
    !isVerifiedSystemUiShift
  ) {
    const isCriticalShift = shiftMagnitude >= GLOBAL_SHIFT_CRITICAL_THRESHOLD_PX;
    issues.push({
      regionId: "whole-frame",
      bbox: { x: 0, y: 0, w: width, h: height },
      kind: "position",
      severity: isCriticalShift ? "critical" : "major",
      figmaNodeId: options.figmaNodeId,
      evidence: {
        signal: "translation_offset",
        value: shiftMagnitude,
        threshold: isCriticalShift
          ? GLOBAL_SHIFT_CRITICAL_THRESHOLD_PX
          : GLOBAL_SHIFT_ISSUE_THRESHOLD_PX,
        expected: `< ${GLOBAL_SHIFT_ISSUE_THRESHOLD_PX}px`,
        actual: `dx=${dx}, dy=${dy}`,
        figmaFileKey: options.figmaFileKey,
        figmaNodeId: options.figmaNodeId,
        figmaPageName: options.figmaPageName,
      },
      suggestedCssFix:
        "画面全体が平行移動しています。意図したスクロール/マージン変更か、レイアウト回帰かを確認してください。",
    });
  }

  const computedVerdict = computeVerdict(
    { alignment: reportAlignment, regionScores, issues },
    options.rasterizationTolerance === true,
  );
  // セクション行がある比較でも、クラスタ行だけを集計した判定を並行して計算し、
  // 厳しい側を採る。ノード木の無い比較はこのクラスタ側の判定だけで合否が決まる
  // ため、個々のクラスタが critical 未満でも重み付き構造が fail 閾値を割る
  // ケースや、pass/fail どちらの条件も満たさない inconclusive をここで揃える。
  const clusterVerdict =
    sectionDiffClusters.length > 0
      ? computeVerdict(
          {
            alignment: reportAlignment,
            regionScores: sectionDiffClusters,
            issues: sectionDiffClusterIssues,
          },
          options.rasterizationTolerance === true,
        )
      : undefined;
  const mergedVerdict =
    clusterVerdict !== undefined &&
    VERDICT_SEVERITY_RANK[clusterVerdict.verdict] > VERDICT_SEVERITY_RANK[computedVerdict.verdict]
      ? {
          ...clusterVerdict,
          rationale: `cluster-level scoring (the same measure that decides comparisons without a node tree) is stricter: ${clusterVerdict.rationale}`,
        }
      : computedVerdict;
  // ノード木の無い比較では採点したクラスタ行だけが合否を決める。上限から外れた
  // クラスタは一度も測っていないので、そこに実差分が無いとは言えない。
  const verdict =
    mergedVerdict.verdict === "pass" && unscoredClusterCountWithoutSections > 0
      ? {
          ...mergedVerdict,
          verdict: "inconclusive" as const,
          rationale: `${unscoredClusterCountWithoutSections} diff cluster(s) beyond the ${MAX_DIFF_CLUSTER_SCORE_COUNT}-cluster scoring limit were not scored, so a pass cannot be confirmed; ${mergedVerdict.rationale}`,
        }
      : mergedVerdict;
  // 採点した行の外にだけ広がる未採点クラスタの面積。採点済みの行と重なる分は行の側で数える。
  const scoredClusterBoxes = regionScores
    .filter((score) => score.regionId.startsWith(DIFF_CLUSTER_REGION_ID_PREFIX))
    .map((score) => score.bbox);
  const unscoredDiffArea =
    unscoredDiffBoxes.length === 0
      ? 0
      : unionArea([...scoredClusterBoxes, ...unscoredDiffBoxes]) - unionArea(scoredClusterBoxes);
  const structuralAssessment = computeWholeImageStructure(
    alignedDesignPixels,
    screenshotPixels,
    width,
    height,
    toContentRegion(width, height, paddingMask),
    options.ignoreMask,
  );
  if (issues.some((issue) => issue.kind === "position" && issue.severity === "critical")) {
    structuralAssessment.verdict = "fail";
    structuralAssessment.rationale += " A critical position difference remains after alignment.";
  }

  // 判定と独立した証拠。ただし矛盾を疑うのは「判定が pass」のときだけなので、
  // それ以外では走査そのものを行わない。全画素が違う比較 (= fail になる比較) で
  // 最も高くつく計算を、使わないまま回さないため。
  let perceptibleDiffRatio: number | undefined;
  if (verdict.verdict === "pass") {
    // letterbox の余白は評価から外す。
    const evaluated = toContentRegion(width, height, paddingMask);
    perceptibleDiffRatio = computePerceptibleDiffRatio(
      alignedDesignPixels,
      screenshotPixels,
      evaluated.x,
      evaluated.y,
      evaluated.x + evaluated.w,
      evaluated.y + evaluated.h,
      width,
      { ignoreMask: options.ignoreMask, outMask: options.perceptibleMask },
    );
  }

  return {
    alignment: reportAlignment,
    regionScores,
    issues,
    weightedAggregate: verdict.weightedAggregate,
    aggregateVerdict: verdict.verdict,
    structuralAssessment,
    rationale: verdict.rationale,
    perceptibleDiffRatio,
    ...(unscoredDiffArea > 0 ? { unscoredDiffArea } : {}),
  };
}
