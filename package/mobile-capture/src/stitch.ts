/**
 * スクロールしながら撮った複数枚を、縦に長い1枚へ繋ぐ。
 *
 * 端末のスクショは同じ内容なら画素まで一致するので、重なりの検出は
 * 行ハッシュの完全一致を第一手にしている。正規化相互相関のような
 * 連続値の相関を使わないのは、決定的な入力に対して余分な計算量を払うだけで
 * 精度が上がらないため。再描画やアニメーションで完全一致が取れなかったときだけ、
 * 行の平均輝度による近似探索へ落とす。
 */

export interface RawImage {
  width: number;
  height: number;
  /** RGBA 8bit。長さは width * height * 4。 */
  data: Uint8Array;
}

export interface FixedBands {
  headerHeight: number;
  footerHeight: number;
  notes: string[];
}

export interface DetectOverlapOptions {
  headerHeight: number;
  footerHeight: number;
  /**
   * 命令したスクロール量から見込まれる重なり行数。
   * 一様な背景では完全一致する候補が複数出るので、その判別に使う。
   */
  expectedOverlap?: number;
  minOverlap?: number;
}

export interface OverlapResult {
  overlap: number;
  method: "exact" | "best-effort";
}

export interface StitchResult {
  image: RawImage;
  headerHeight: number;
  footerHeight: number;
  /** 各隣接ペアで捨てた重なり行数。長さは frames.length - 1。 */
  overlaps: number[];
  notes: string[];
}

/**
 * 固定帯とみなしてよい高さの上限（画面高に対する比）。
 *
 * これを超える帯は「固定ヘッダーが極端に高い画面」より
 * 「そもそもスクロールしていない / 背景が一様」である可能性のほうが高い。
 * 切り取ると本文を落とすので、判定を捨てて帯なしとして扱う（under-crop）。
 */
export const MAX_FIXED_BAND_RATIO = 0.4;

/**
 * 繋いだ1枚の画素数の上限。
 *
 * 1440x3200 の端末で20枚繋ぐと、およそ5,700万画素で 229MB の領域を一度に確保する。
 * 元の各フレームもまだ持っとるので、比較側の上限（4,000万画素）に届く前に
 * この工程だけでメモリを使い切る。確保する前に、理由の分かる失敗として弾く。
 */
export const MAX_STITCHED_PIXELS = 40_000_000;

/** 完全一致候補のうち、画素まで検証する上限。一様な画面では候補が大量に出る。 */
const MAX_EXACT_CANDIDATE_VERIFICATIONS = 16;

/**
 * 近似探索の重なり候補の下限。これより浅い重なりしか採れないときは
 * スクロールがほぼ1画面進んだか、画面端の UI 帯どうしが偶然揃ったかで、
 * 本文として採るには情報が少なすぎる。
 */
const BEST_EFFORT_BAND_ROWS = 32;

/**
 * 近似採点で「同じ行」と見なす署名差の上限。端末描画の揺れ (小数オフセットの
 * アンチエイリアス等) は数バイト分の平均差に収まるので、それより大きい差は
 * 別の内容が写っているものとして数える。
 */
const ROW_AGREE_TOLERANCE = 8;

// 同じ位置の根拠にする加重一致率の下限。画面下の大きなトーストは
// 画面高の 2 割前後を覆うので、特徴のある行の 7 割が同じ位置に残って
// いれば位置判定の根拠にする。
const SAME_POSITION_MIN_UNCHANGED_ROW_RATIO = 0.7;

// 余白や繰り返しの行だけでは位置の根拠にならない。画面内で何度も現れる
// 行ほど重みを下げ、特徴のある行が画面の 2 割未満しか無いときは、同じ
// 位置と断言せず撮影を続ける。
const SAME_POSITION_MIN_DISTINCTIVE_ROW_RATIO = 0.2;

// 同じ位置よりずらした位置のほうが特徴のある行を説明できるなら、実際に
// 動いた可能性が高い。点滅や再描画の揺れで少し上下しても移動と見なさ
// ないよう、1 割の差を要求する。
const SAME_POSITION_SHIFT_EVIDENCE_MARGIN = 0.1;

// ずらし量の採点に使う重なりの下限。浅い重なりは少数の行の偶然一致で
// 1 や 0 に振れるので、画面の 3 割未満は位置の根拠にしない。
const SAME_POSITION_MIN_ALIGNMENT_OVERLAP_RATIO = 0.3;

function assertSameDimensions(frames: readonly RawImage[]): void {
  const [first] = frames;
  if (!first) return;
  for (const frame of frames) {
    if (frame.width !== first.width || frame.height !== first.height) {
      throw new Error(
        `Scroll captures must share the same dimensions (got ${first.width}x${first.height} and ${frame.width}x${frame.height}).`,
      );
    }
  }
}

/**
 * 下端かどうかを見るときに、どれだけの行が変わっていても「同じ画面」と見なすか。
 *
 * 読み込み中の輪、点滅するカーソル、動画、時計が写っとると、下端で撮った2枚は
 * 決してバイト単位では一致せん。一致だけを条件にすると下端に着いたと分からず、
 * 同じ画面を上限まで撮り続けて、それを近似で繋いだ嘘の縦長画像になる。
 * 数行ぶんの揺れは無視して、本文が送られたかどうかで判断する。
 */
export const BOTTOM_CHANGED_ROW_RATIO = 0.05;

/**
 * 2枚が実質同じ画面か。変わった行の割合がしきい値以下なら同じと見なす。
 * 行の一部だけ変わっても、その行は「変わった」と数える。
 */
export function imagesNearlyIdentical(
  a: RawImage,
  b: RawImage,
  changedRowRatio: number = BOTTOM_CHANGED_ROW_RATIO,
): boolean {
  if (a.width !== b.width || a.height !== b.height || a.data.length !== b.data.length) {
    return false;
  }
  if (!Number.isFinite(changedRowRatio) || changedRowRatio < 0 || changedRowRatio > 1) {
    throw new Error(`changedRowRatio must be between 0 and 1: got ${String(changedRowRatio)}`);
  }
  const allowedChangedRows = Math.floor(a.height * changedRowRatio);
  let changedRows = 0;
  for (let y = 0; y < a.height; y++) {
    if (rowsEqual(a, y, b, y)) continue;
    changedRows++;
    if (changedRows > allowedChangedRows) return false;
  }
  return true;
}

interface WeightedPositionEvidence {
  samePositionScore: number;
  bestShiftedScore: number;
  distinctiveRowRatio: number;
}

/**
 * 行の縦ずれごとの一致度を、画面内で繰り返さない行ほど強く数えて返す。
 *
 * 一様な余白は動いても動かなくても同じ位置で一致するので、生の行一致率は
 * 位置の根拠にならない。逆に文字や図形を含む行は、実際に scroll した
 * 画面では同じ縦位置から外れ、正しいずらし量でだけ揃う。繰り返し回数で
 * 重み付けないと、余白が広い画面で「7割同じ」だけを根拠に移動した枠を
 * 捨ててしまう。
 */
function weightedPositionEvidence(a: RawImage, b: RawImage): WeightedPositionEvidence {
  const aHashes = rowHashes(a);
  const bHashes = rowHashes(b);
  // 固定ヘッダー/フッターは、本文が動いても同じ位置へ残る。位置判定の
  // 証拠に入れると、固定帯の一致だけで実際に動いた枠を捨てる。結合時と
  // 同じ帯の判定をここでも使い、本文だけで動きを見る。
  const fixedBands = detectFixedBands([a, b]);
  const bodyStart = fixedBands.headerHeight;
  const bodyEnd = Math.max(bodyStart, a.height - fixedBands.footerHeight);
  const bodyHeight = bodyEnd - bodyStart;
  if (bodyHeight === 0) {
    return { samePositionScore: 0, bestShiftedScore: 0, distinctiveRowRatio: 0 };
  }

  const aFrequency = new Map<number, number>();
  for (let y = bodyStart; y < bodyEnd; y++) {
    aFrequency.set(aHashes[y], (aFrequency.get(aHashes[y]) ?? 0) + 1);
  }
  const aWeights = new Float64Array(a.height);
  let weightSum = 0;
  for (let y = bodyStart; y < bodyEnd; y++) {
    const weight = 1 / (aFrequency.get(aHashes[y]) ?? 1);
    aWeights[y] = weight;
    weightSum += weight;
  }

  const bRowsByHash = new Map<number, number[]>();
  for (let y = 0; y < b.height; y++) {
    const rows = bRowsByHash.get(bHashes[y]);
    if (rows) rows.push(y);
    else bRowsByHash.set(bHashes[y], [y]);
  }

  const minOverlap = Math.max(
    1,
    Math.floor(bodyHeight * SAME_POSITION_MIN_ALIGNMENT_OVERLAP_RATIO),
  );
  const minShift = -bodyHeight + minOverlap;
  const maxShift = bodyHeight - minOverlap;
  const shiftMatches = new Map<number, number>();
  for (let aY = bodyStart; aY < bodyEnd; aY++) {
    const weight = aWeights[aY];
    for (const bY of bRowsByHash.get(aHashes[aY]) ?? []) {
      const shift = bY - aY;
      if (shift < minShift || shift > maxShift) continue;
      shiftMatches.set(shift, (shiftMatches.get(shift) ?? 0) + weight);
    }
  }

  // shift は b の行番号 - a の行番号。分母はその重なりで a 側に残る
  // 特徴量なので、送り量が大きい候補ほど分母が小さくなる。浅い重なりは
  // 少数行の偶然一致で振れるため、候補自体を画面高の 3 割以上に限る。
  // 固定帯の点滅は正しい shift でも一致しないが、動いた本文は正しい
  // shift でだけ揃うので、同じ位置との差で点滅と移動を分けられる。
  const weightPrefix = new Float64Array(a.height + 1);
  for (let y = 0; y < a.height; y++) weightPrefix[y + 1] = weightPrefix[y] + aWeights[y];
  const scoreAt = (shift: number): number => {
    const overlapStart = Math.max(bodyStart, shift < 0 ? -shift : 0);
    const overlapEnd = Math.min(bodyEnd, shift > 0 ? a.height - shift : a.height);
    const denominator = weightPrefix[overlapEnd] - weightPrefix[overlapStart];
    if (denominator <= 0) return 0;
    return (shiftMatches.get(shift) ?? 0) / denominator;
  };

  let bestShiftedScore = 0;
  for (let shift = minShift; shift <= maxShift; shift++) {
    if (shift === 0) continue;
    bestShiftedScore = Math.max(bestShiftedScore, scoreAt(shift));
  }

  return {
    samePositionScore: scoreAt(0),
    bestShiftedScore,
    distinctiveRowRatio: weightSum / bodyHeight,
  };
}

/**
 * 2枚が同じ scroll 位置か。点滅する帯や時計で一部の行が変わっていても、
 * 特徴のある行が同じ縦位置に残っていれば同じ位置と見なす。
 *
 * 画面内で繰り返す余白だけを見ると、scroll 済みの画面でも同じ位置へ
 * 高い割合で一致する。そこで同じ位置へ残った一致と、縦にずらした時の
 * 一致を比べ、根拠が余白へ偏る画面では同じ位置と断言しない。根拠が
 * 足りない時に false を返すのは、撮影上限まで余分に進む副作用より、
 * 実際に動いた枠を捨てて末尾の内容を欠かす副作用のほうが重いため。
 */
export function imagesAtSameScrollPosition(a: RawImage, b: RawImage): boolean {
  if (a.width !== b.width || a.height !== b.height || a.data.length !== b.data.length) {
    return false;
  }
  if (imagesNearlyIdentical(a, b)) return true;

  const evidence = weightedPositionEvidence(a, b);
  if (evidence.distinctiveRowRatio < SAME_POSITION_MIN_DISTINCTIVE_ROW_RATIO) return false;
  if (
    evidence.bestShiftedScore >=
    evidence.samePositionScore + SAME_POSITION_SHIFT_EVIDENCE_MARGIN
  ) {
    return false;
  }
  return evidence.samePositionScore >= SAME_POSITION_MIN_UNCHANGED_ROW_RATIO;
}

export function imagesIdentical(a: RawImage, b: RawImage): boolean {
  if (a.width !== b.width || a.height !== b.height || a.data.length !== b.data.length) {
    return false;
  }
  for (let i = 0; i < a.data.length; i++) {
    if (a.data[i] !== b.data[i]) return false;
  }
  return true;
}

function rowsEqual(a: RawImage, aY: number, b: RawImage, bY: number): boolean {
  const stride = a.width * 4;
  const aStart = aY * stride;
  const bStart = bY * stride;
  for (let i = 0; i < stride; i++) {
    if (a.data[aStart + i] !== b.data[bStart + i]) return false;
  }
  return true;
}

// 時計や通知アイコンは固定帯の中で少数の画素だけ変わる。行全体の完全一致を
// 求めると system bar の途中で帯の判定が切れ、残りが本文へ混ざって縫い目を狂わせる。
// 許すのは局所差分だけにする。画素値の小さな差まで無視すると、単調に変わる本文の
// 行まで固定帯へ誤認するので、1画素でも違えば数える。
const FIXED_BAND_MAX_DIFFERING_PIXEL_RATIO = 0.05;

function rowsEqualWithinFixedBandNoise(a: RawImage, aY: number, b: RawImage, bY: number): boolean {
  const stride = a.width * 4;
  const aStart = aY * stride;
  const bStart = bY * stride;
  const maxDifferingPixels = Math.floor(a.width * FIXED_BAND_MAX_DIFFERING_PIXEL_RATIO);
  let differingPixels = 0;
  for (let x = 0; x < a.width; x += 1) {
    const offset = x * 4;
    if (
      a.data[aStart + offset] === b.data[bStart + offset] &&
      a.data[aStart + offset + 1] === b.data[bStart + offset + 1] &&
      a.data[aStart + offset + 2] === b.data[bStart + offset + 2]
    ) {
      continue;
    }
    differingPixels += 1;
    if (differingPixels > maxDifferingPixels) return false;
  }
  return true;
}

/**
 * 次の画面の先頭 overlap 行の並びが、前の画面の本文の中で縫い目の位置
 * (本文の末尾) にしか現れないかを返す。別の位置にも現れるなら、その一致は
 * 繰り返しの見た目が揃っただけで、位置を決める根拠にならん。
 */
function occursOnlyAtSeam(
  previousHashes: Uint32Array,
  nextHashes: Uint32Array,
  headerHeight: number,
  bodyHeight: number,
  overlap: number,
): boolean {
  const seamStart = headerHeight + bodyHeight - overlap;
  // 縫い目のすぐ上から遡って探す。余白帯のような繰り返しは隣の位置ですぐ
  // 見つかるので、長い帯で候補が多いときも走査が本文全体まで伸びにくい。
  for (let start = seamStart - 1; start >= headerHeight; start--) {
    let same = true;
    for (let offset = 0; offset < overlap; offset++) {
      if (previousHashes[start + offset] !== nextHashes[headerHeight + offset]) {
        same = false;
        break;
      }
    }
    if (same) return false;
  }
  return true;
}

function rowHashes(image: RawImage): Uint32Array {
  const stride = image.width * 4;
  const hashes = new Uint32Array(image.height);
  for (let y = 0; y < image.height; y++) {
    const start = y * stride;
    let hash = 0x811c9dc5;
    for (let i = 0; i < stride; i++) {
      hash ^= image.data[start + i];
      hash = Math.imul(hash, 0x01000193);
    }
    hashes[y] = hash >>> 0;
  }
  return hashes;
}

/** 行ごとのバイト平均。近似探索で使う、画素を全部見ないための要約値。 */
function rowSignatures(image: RawImage): Float64Array {
  const stride = image.width * 4;
  const signatures = new Float64Array(image.height);
  for (let y = 0; y < image.height; y++) {
    const start = y * stride;
    let sum = 0;
    for (let i = 0; i < stride; i++) sum += image.data[start + i];
    signatures[y] = sum / stride;
  }
  return signatures;
}

/**
 * 全フレームで同じ位置に写り続ける上下の帯を返す。
 *
 * 固定ヘッダー/フッターは毎回写るので、そのまま繋ぐと同じ帯が何度も縦に並ぶ。
 * 判定が付かない場合は帯なし（=切り取らない）に倒して、その旨を notes へ残す。
 */
export function detectFixedBands(frames: readonly RawImage[]): FixedBands {
  assertSameDimensions(frames);
  const notes: string[] = [];
  const [first] = frames;
  if (!first || frames.length < 2) {
    return { headerHeight: 0, footerHeight: 0, notes };
  }

  const { height } = first;
  const limit = Math.floor(height * MAX_FIXED_BAND_RATIO);

  // 比べる行を引数で渡す。ループ内で関数を作って外側の変数を掴むと、
  // 掴んだ時点の値かどうかが読みで分からんようになる。
  const allFramesShareRow = (row: number): boolean =>
    frames.every((frame) => rowsEqualWithinFixedBandNoise(frame, row, first, row));

  let headerHeight = 0;
  while (headerHeight < height && allFramesShareRow(headerHeight)) {
    headerHeight++;
  }

  let footerHeight = 0;
  while (footerHeight < height - headerHeight && allFramesShareRow(height - 1 - footerHeight)) {
    footerHeight++;
  }

  if (headerHeight > limit) {
    notes.push(
      `固定ヘッダーの判定が付きませんでした (上から ${headerHeight}px が全フレームで同一で、画面高の ${MAX_FIXED_BAND_RATIO * 100}% を超えます)。本文を落とさないよう、ヘッダーの切り取りは行っていません。`,
    );
    headerHeight = 0;
  }
  if (footerHeight > limit) {
    notes.push(
      `固定フッターの判定が付きませんでした (下から ${footerHeight}px が全フレームで同一で、画面高の ${MAX_FIXED_BAND_RATIO * 100}% を超えます)。本文を落とさないよう、フッターの切り取りは行っていません。`,
    );
    footerHeight = 0;
  }

  return { headerHeight, footerHeight, notes };
}

function resolveBodyHeight(image: RawImage, headerHeight: number, footerHeight: number): number {
  const bodyHeight = image.height - headerHeight - footerHeight;
  if (bodyHeight <= 0) {
    throw new Error(
      `Fixed bands (header ${headerHeight}px + footer ${footerHeight}px) leave no scrollable body in a ${image.height}px tall capture.`,
    );
  }
  return bodyHeight;
}

/** 前後2枚の本文領域が何行ぶん重なっているかを返す。 */
export function detectOverlap(
  previous: RawImage,
  next: RawImage,
  options: DetectOverlapOptions,
): OverlapResult {
  assertSameDimensions([previous, next]);
  const { headerHeight, footerHeight } = options;
  const bodyHeight = resolveBodyHeight(previous, headerHeight, footerHeight);
  const expected = options.expectedOverlap;
  // 偶然一致の掴み損ないを防ぐ下限は近似側と同じ fling 由来の 1/4 に揃える。
  // /2 のままだと指令の 1.3 倍前後の fling で実際に起きる浅い重なり
  // (見込みの 0.5x 直下) が exact 候補から外れて近似へ落ちる (実測)。
  const minOverlap = Math.max(
    1,
    options.minOverlap ?? (expected === undefined ? 1 : Math.floor(expected / 4)),
  );

  // 見込みの半分より浅い exact 一致は、その行の並びが前の画面の中で
  // 縫い目の位置にしか現れないときだけ採る。下限を 1/4 へ下げたぶん、
  // 余白帯や一覧の項目ごとに繰り返す部品のように、前の末尾と次の先頭が
  // たまたま揃う浅い一致が exact として通り、本物の縫い目 (1 行でも揺れて
  // exact にならんもの) より先に採られてしまう。そうした並びは前の画面の
  // 別の位置にも現れるので、位置の根拠にならんものとして近似へ回す。
  const shallowExactLimit =
    options.minOverlap === undefined && expected !== undefined ? Math.floor(expected / 2) : 0;

  const previousHashes = rowHashes(previous);
  const nextHashes = rowHashes(next);

  const candidates: number[] = [];
  for (let overlap = bodyHeight; overlap >= minOverlap; overlap--) {
    let matched = true;
    for (let offset = 0; offset < overlap; offset++) {
      const previousRow = headerHeight + bodyHeight - overlap + offset;
      const nextRow = headerHeight + offset;
      if (previousHashes[previousRow] !== nextHashes[nextRow]) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;
    // 浅い候補は検証枠 (MAX_EXACT_CANDIDATE_VERIFICATIONS) を使う前にふるう。
    // 外す候補が枠を埋めると、見込みから遠い深い本物の縫い目が枠から押し出される。
    if (
      overlap < shallowExactLimit &&
      !occursOnlyAtSeam(previousHashes, nextHashes, headerHeight, bodyHeight, overlap)
    ) {
      continue;
    }
    candidates.push(overlap);
  }

  // ハッシュ一致は候補の絞り込みでしかない。採用する1件だけ画素まで確かめる。
  // 見込み値に近い順に見るのは、一様な背景で候補が大量に出たときに
  // 本命が先頭へ来るようにするため。
  const ordered =
    expected === undefined
      ? candidates
      : [...candidates].sort((a, b) => Math.abs(a - expected) - Math.abs(b - expected));

  for (const overlap of ordered.slice(0, MAX_EXACT_CANDIDATE_VERIFICATIONS)) {
    let verified = true;
    for (let offset = 0; offset < overlap; offset++) {
      const previousRow = headerHeight + bodyHeight - overlap + offset;
      const nextRow = headerHeight + offset;
      if (!rowsEqual(previous, previousRow, next, nextRow)) {
        verified = false;
        break;
      }
    }
    if (verified) return { overlap, method: "exact" };
  }

  return {
    overlap: bestEffortOverlap(previous, next, headerHeight, bodyHeight, options.expectedOverlap),
    method: "best-effort",
  };
}

const ROW_FEATURE_BINS = 4;
const ROW_FEATURE_MATCH_TOLERANCE = 24;
const ROW_FEATURE_TIE_TOLERANCE = 0.5;

/** 行を横方向の区画ごとの RGB 平均へ畳む。alpha は固定なので位置合わせの情報に入れない。 */
function rowFeatures(image: RawImage): number[][] {
  const stride = image.width * 4;
  const features: number[][] = [];
  for (let y = 0; y < image.height; y += 1) {
    const row: number[] = [];
    for (let bin = 0; bin < ROW_FEATURE_BINS; bin += 1) {
      const startX = Math.floor((bin * image.width) / ROW_FEATURE_BINS);
      const endX = Math.floor(((bin + 1) * image.width) / ROW_FEATURE_BINS);
      const sums = [0, 0, 0];
      for (let x = startX; x < endX; x += 1) {
        const offset = y * stride + x * 4;
        sums[0] += image.data[offset];
        sums[1] += image.data[offset + 1];
        sums[2] += image.data[offset + 2];
      }
      const count = Math.max(1, endX - startX);
      row.push(sums[0] / count, sums[1] / count, sums[2] / count);
    }
    features.push(row);
  }
  return features;
}

function featureDistance(a: readonly number[], b: readonly number[]): number {
  // bin ごとに RGB 差の最大を取ってから bin を平均する。全次元を一括平均したり
  // RGB を平均したりすると、1チャンネルだけ動く行で色差が薄まり、隣の行まで
  // 同値扱いになってずれの票が本命の前後へ滲む。
  let sum = 0;
  for (let bin = 0; bin < ROW_FEATURE_BINS; bin += 1) {
    const offset = bin * 3;
    sum += Math.max(
      Math.abs(a[offset] - b[offset]),
      Math.abs(a[offset + 1] - b[offset + 1]),
      Math.abs(a[offset + 2] - b[offset + 2]),
    );
  }
  return sum / ROW_FEATURE_BINS;
}

/**
 * 本文の行を個別に前の画面へ照合し、最も多くの行が指す縦方向のずれを返す。
 *
 * 行平均で重なり全体を採点すると、ブラウザのツールバーやトーストのように
 * 縦位置へ乗る UI が浅い重なりを深い偶然一致へ埋めてしまう。行ごとの照合は
 * その UI 行だけを外れ値として捨てられる。繰り返しの行は候補全部へ票を割り、
 * 本物の移動量には固有な行の票が集中するようにする。
 */
function collectShiftVotes(
  previousFeatures: readonly (readonly number[])[],
  nextFeatures: readonly (readonly number[])[],
  headerHeight: number,
  bodyHeight: number,
  minOverlap: number,
): Map<number, number> {
  const votes = new Map<number, number>();

  for (let nextRow = 0; nextRow < bodyHeight; nextRow += 1) {
    const nextFeature = nextFeatures[headerHeight + nextRow];
    const distances: number[] = [];
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let previousRow = 0; previousRow < bodyHeight; previousRow += 1) {
      const distance = featureDistance(previousFeatures[headerHeight + previousRow], nextFeature);
      distances.push(distance);
      if (distance < bestDistance) bestDistance = distance;
    }
    if (bestDistance > ROW_FEATURE_MATCH_TOLERANCE) continue;

    const tieLimit = bestDistance + ROW_FEATURE_TIE_TOLERANCE;
    const tiedRows: number[] = [];
    for (let previousRow = 0; previousRow < bodyHeight; previousRow += 1) {
      if (distances[previousRow] <= tieLimit) tiedRows.push(previousRow);
    }
    if (tiedRows.length === 0) continue;

    // 同じ行が周期コンテンツの複数位置へ並ぶ時は、その1行では位置を決められない。
    // 票を割って本命だけを増やさず、固有な行が集まったずれを勝たせる。
    const quality = 1 - bestDistance / (ROW_FEATURE_MATCH_TOLERANCE * 2);
    const weight = quality / tiedRows.length;
    for (const previousRow of tiedRows) {
      const shift = previousRow - nextRow;
      if (shift < 0 || shift > bodyHeight - minOverlap) continue;
      votes.set(shift, (votes.get(shift) ?? 0) + weight);
    }
  }

  return votes;
}

function featureVotingOverlap(
  previous: RawImage,
  next: RawImage,
  headerHeight: number,
  bodyHeight: number,
  minOverlap: number,
): number | undefined {
  const votes = collectShiftVotes(
    rowFeatures(previous),
    rowFeatures(next),
    headerHeight,
    bodyHeight,
    minOverlap,
  );

  let bestShift: number | undefined;
  let bestVotes = 0;
  let runnerUpVotes = 0;
  for (const [shift, count] of votes) {
    if (count > bestVotes) {
      runnerUpVotes = bestVotes;
      bestVotes = count;
      bestShift = shift;
    } else if (count > runnerUpVotes) {
      runnerUpVotes = count;
    }
  }
  if (bestShift === undefined) return undefined;

  // 小さい画面でも数行、通常の画面では本文の1.5%だけ裏付けが無い時は、
  // 周期行の散らかった票を根拠にしない。周期コンテンツでは深い重なりにも
  // 同じ帯の票が乗るので、次点を大きく離れた時だけ行照合を採用する。
  // どちらも足りない時は従来の行平均へ落とす。
  const minimumVotes = Math.max(3, bodyHeight * 0.015);
  if (bestVotes < minimumVotes || bestVotes < runnerUpVotes * 1.5) return undefined;
  return bodyHeight - bestShift;
}

function bestEffortOverlap(
  previous: RawImage,
  next: RawImage,
  headerHeight: number,
  bodyHeight: number,
  expectedOverlap?: number,
): number {
  // 見込みが分かっとるのにその 1/4 も無い重なりは、UI 帯どうしや暗帯だけが
  // 偶然揃った短い一致の可能性が高い。指令量の 1.5 倍を超える fling は
  // 想定外なので、そこまで浅い候補は外しておく (指令 0.6 画面 × 1.5 ≒ 本文の
  // 9 割を一度に送る計算)。実機では指令の 1.3 倍前後の fling が実測される。
  const minOverlap = Math.max(
    Math.min(BEST_EFFORT_BAND_ROWS, bodyHeight),
    expectedOverlap === undefined ? 0 : Math.floor(expectedOverlap / 4),
  );
  const previousSignatures = rowSignatures(previous);
  const nextSignatures = rowSignatures(next);

  // 近似スコアは重なり候補の全行で取る。フレームの端はブラウザや OS の
  // UI (ツールバー・ナビゲーション帯) が写り込む場所で、先頭の固定幅だけを
  // 指紋にすると、その帯で窓が埋まって実スクロール量と無関係な位置へ
  // 繋ぎ目を取る (実機の device legs で実測)。採点は「一致しない行の割合」。
  // 行どうしの差がどれだけ大きくても寄与は 1 で頭打ちなので輝度差の和より
  // 頑健で、割合にするのは生の不一致数だと浅い重なりほど分子が小さくなって
  // 不一致が多いはずの候補が逆に勝つ (実機の末尾バウンスで実測) ため。
  const votedOverlap = featureVotingOverlap(previous, next, headerHeight, bodyHeight, minOverlap);
  if (votedOverlap !== undefined) return votedOverlap;

  const scores = new Float64Array(bodyHeight + 1);
  let bestScore = Number.POSITIVE_INFINITY;
  for (let overlap = minOverlap; overlap <= bodyHeight; overlap++) {
    const base = headerHeight + bodyHeight - overlap;
    let disagreements = 0;
    for (let row = 0; row < overlap; row++) {
      const diff = Math.abs(previousSignatures[base + row] - nextSignatures[headerHeight + row]);
      if (diff > ROW_AGREE_TOLERANCE) disagreements++;
    }
    const score = disagreements / overlap;
    scores[overlap] = score;
    if (score < bestScore) bestScore = score;
  }

  // 縞や暗帯のような周期コンテンツでは、実際の繋ぎ目以外にも同程度の
  // 最小スコアが並ぶ。見込みの重なりに最も近い候補を採る。見込みが無い
  // ときは従来どおり重なり最大の位置を返す。行署名の衝突で近似一致は
  // 数%揺れるのと、正解のすぐ隣は行がずれても「似た行」として数えられて
  // スコアが緩やかにしか悪化しないので、「ほぼ最小」の幅は絶対 5% か
  // 最小値の 5% の大きい方で取る。
  const scoreTolerance = Math.max(0.05, bestScore * 0.05);
  let bestOverlap = bodyHeight;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let overlap = minOverlap; overlap <= bodyHeight; overlap++) {
    if (scores[overlap] > bestScore + scoreTolerance) continue;
    const distance = expectedOverlap === undefined ? -overlap : Math.abs(overlap - expectedOverlap);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestOverlap = overlap;
    }
  }
  return bestOverlap;
}

function copyRows(
  target: RawImage,
  targetY: number,
  source: RawImage,
  sourceY: number,
  rowCount: number,
): void {
  if (rowCount <= 0) return;
  const stride = source.width * 4;
  target.data.set(
    source.data.subarray(sourceY * stride, (sourceY + rowCount) * stride),
    targetY * stride,
  );
}

/** スクロール撮影した複数枚を1枚へ繋ぐ。固定帯はヘッダーを先頭から、フッターを末尾から1回だけ入れる。 */
export function stitchScrollFrames(
  frames: readonly RawImage[],
  options: { expectedOverlap?: number } = {},
): StitchResult {
  if (frames.length === 0) {
    throw new Error("stitchScrollFrames requires at least one capture.");
  }
  assertSameDimensions(frames);
  const [first] = frames;
  if (frames.length === 1) {
    return { image: first, headerHeight: 0, footerHeight: 0, overlaps: [], notes: [] };
  }

  const bands = detectFixedBands(frames);
  const notes = [...bands.notes];
  const bodyHeight = resolveBodyHeight(first, bands.headerHeight, bands.footerHeight);

  const overlaps: number[] = [];
  let bestEffortCount = 0;
  for (let index = 1; index < frames.length; index++) {
    const result = detectOverlap(frames[index - 1], frames[index], {
      headerHeight: bands.headerHeight,
      footerHeight: bands.footerHeight,
      expectedOverlap: options.expectedOverlap,
    });
    if (result.method === "best-effort") bestEffortCount++;
    overlaps.push(Math.min(result.overlap, bodyHeight));
  }
  if (bestEffortCount > 0) {
    notes.push(
      `${bestEffortCount} 箇所で重なりの完全一致が取れず、行の平均輝度による近似で繋いでいます。繋ぎ目の位置がずれている可能性があります。`,
    );
  }

  const newRowsPerFrame = overlaps.map((overlap) => Math.max(0, bodyHeight - overlap));
  const totalHeight =
    bands.headerHeight +
    bodyHeight +
    newRowsPerFrame.reduce((sum, rows) => sum + rows, 0) +
    bands.footerHeight;

  // 領域を確保する前に上限で弾く。確保してから落ちると、原因が
  // 「メモリが足りん」としか分からず、どう直せばええかが伝わらん。
  const stitchedPixelCount = first.width * totalHeight;
  if (stitchedPixelCount > MAX_STITCHED_PIXELS) {
    throw new Error(
      `Stitched capture would be ${first.width}x${totalHeight} (${stitchedPixelCount} px), above the ${MAX_STITCHED_PIXELS} px ceiling. Capture fewer frames with maxCaptures, or compare one section at a time with set_crop_region.`,
    );
  }

  const image: RawImage = {
    width: first.width,
    height: totalHeight,
    data: new Uint8Array(first.width * totalHeight * 4),
  };

  let cursor = 0;
  copyRows(image, cursor, first, 0, bands.headerHeight);
  cursor += bands.headerHeight;
  copyRows(image, cursor, first, bands.headerHeight, bodyHeight);
  cursor += bodyHeight;

  for (let index = 1; index < frames.length; index++) {
    const newRows = newRowsPerFrame[index - 1];
    copyRows(image, cursor, frames[index], bands.headerHeight + overlaps[index - 1], newRows);
    cursor += newRows;
  }

  const last = frames[frames.length - 1];
  copyRows(image, cursor, last, last.height - bands.footerHeight, bands.footerHeight);

  return {
    image,
    headerHeight: bands.headerHeight,
    footerHeight: bands.footerHeight,
    overlaps,
    notes,
  };
}
