#!/usr/bin/env node
/**
 * FigDiff の合否と、独立オラクルの合否が一致するかを検査する。
 *
 * 自己認証の禁止: FigDiff の正しさを FigDiff 自身のスコアで裏付けると、判定が
 * ズレたときに両方一緒にズレて気づけん。このスクリプトは FigDiff のコードを
 * 一切読み込まず、oracle-compare.mjs (Sharp と pixelmatch だけを使う) を
 * 外から叩いて合否を出す。
 *
 * ゴールデン検体の expected.json が持つ期待合否は、FigDiff 側の
 * fixture-runner.test.ts が「FigDiff の判定 == 期待合否」を検証しとる。
 * ここで「オラクルの判定 == 期待合否」を示せば、両者が同じ正解に対して
 * 独立に一致していることになる。
 */

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// 試験では一時ディレクトリの検体を読ませるため、場所だけ環境変数で差し替えられる。
const FIXTURE_ROOT =
  process.env.FIGDIFF_ORACLE_FIXTURE_ROOT ?? path.join(__dirname, "../verification/fixture");
const ORACLE = path.join(__dirname, "oracle-compare.mjs");
// fixture-runner.test.ts と同じく、FigDiff ではない生画素の裏付けを使う。
// ここでも FigDiff 本体のコードは読まず、画像のdecodeだけ sharp に任せる。
const sharp = createRequire(path.join(__dirname, "../app/mcp-server/package.json"))("sharp");
const rgbCache = new Map();

const loadRgbRaw = async (filePath) => {
  if (!rgbCache.has(filePath)) {
    rgbCache.set(
      filePath,
      sharp(filePath)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true })
        .then(({ data, info }) => {
          const rgb = Buffer.alloc(info.width * info.height * 3);
          for (let i = 0; i < info.width * info.height; i += 1) {
            if (data[i * 4 + 3] !== 255) {
              throw new Error(`${filePath}: non-opaque pixel at index ${i}`);
            }
            data.copy(rgb, i * 3, i * 4, i * 4 + 3);
          }
          return { data: rgb, width: info.width, height: info.height };
        }),
    );
  }
  return rgbCache.get(filePath);
};

const strongPixelDiffRatio = (left, right) => {
  if (left.width !== right.width || left.height !== right.height) return 1;
  let diff = 0;
  const total = left.width * left.height;
  for (let i = 0; i < total; i += 1) {
    const offset = i * 3;
    const delta = Math.max(
      Math.abs(left.data[offset] - right.data[offset]),
      Math.abs(left.data[offset + 1] - right.data[offset + 1]),
      Math.abs(left.data[offset + 2] - right.data[offset + 2]),
    );
    if (delta > 40) diff += 1;
  }
  return diff / total;
};

const matchesIndependentTranslation = (base, shifted, dx, dy) => {
  if (base.width !== shifted.width || base.height !== shifted.height) return false;
  for (let y = 0; y < shifted.height; y += 1) {
    const sourceY = Math.min(Math.max(y - dy, 0), base.height - 1);
    for (let x = 0; x < shifted.width; x += 1) {
      const sourceX = Math.min(Math.max(x - dx, 0), base.width - 1);
      const targetOffset = (y * shifted.width + x) * 3;
      const sourceOffset = (sourceY * base.width + sourceX) * 3;
      if (
        shifted.data[targetOffset] !== base.data[sourceOffset] ||
        shifted.data[targetOffset + 1] !== base.data[sourceOffset + 1] ||
        shifted.data[targetOffset + 2] !== base.data[sourceOffset + 2]
      ) {
        return false;
      }
    }
  }
  return true;
};

const evaluatePixelDiffEvidence = async (dir, expected, variant) => {
  const rule = variant.independentPixelDiffRatio;
  const referenceFile = rule.against === "figma" ? expected.figmaFrame : "impl-correct.png";
  const [variantRgb, referenceRgb] = await Promise.all([
    loadRgbRaw(path.join(dir, variant.image)),
    loadRgbRaw(path.join(dir, referenceFile)),
  ]);
  const ratio = strongPixelDiffRatio(variantRgb, referenceRgb);
  const inRange =
    (rule.min === undefined || ratio >= rule.min) && (rule.max === undefined || ratio <= rule.max);
  return {
    kind: "pixelDiffRatio",
    ok: inRange,
    detail: `${referenceFile} との強差分率 ${ratio.toFixed(6)} が宣言範囲 ${rule.min ?? 0}..${rule.max ?? 1}`,
  };
};

const evaluateTranslationEvidence = async (dir, variant) => {
  const [base, shifted] = await Promise.all([
    loadRgbRaw(path.join(dir, "impl-correct.png")),
    loadRgbRaw(path.join(dir, variant.image)),
  ]);
  const { dx, dy } = variant.independentTranslation;
  return {
    kind: "translation",
    ok: matchesIndependentTranslation(base, shifted, dx, dy),
    detail: `impl-correct の (${dx},${dy}) 平行移動とraw画素が一致`,
  };
};

const buildIgnoredMask = (width, height, regions) => {
  const ignored = new Uint8Array(width * height);
  for (const region of regions) {
    const left = Math.max(0, Math.floor(region.x));
    const top = Math.max(0, Math.floor(region.y));
    const right = Math.min(width, Math.floor(region.x + region.width));
    const bottom = Math.min(height, Math.floor(region.y + region.height));
    for (let y = top; y < bottom; y += 1) ignored.fill(1, y * width + left, y * width + right);
  }
  return ignored;
};

const measureSystemUiAlignment = (design, screenshot, translation, regions) => {
  const width = design.width;
  const height = design.height;
  const ignored = buildIgnoredMask(width, height, regions);
  let evaluated = 0;
  let diff = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (ignored[y * width + x] === 1) continue;
      evaluated += 1;
      const sourceX = x - translation.x;
      const sourceY = y - translation.y;
      const targetOffset = (y * width + x) * 3;
      const inBounds = sourceX >= 0 && sourceX < width && sourceY >= 0 && sourceY < height;
      if (!inBounds) {
        diff += 1;
        continue;
      }
      const sourceOffset = (sourceY * width + sourceX) * 3;
      if (
        design.data[sourceOffset] !== screenshot.data[targetOffset] ||
        design.data[sourceOffset + 1] !== screenshot.data[targetOffset + 1] ||
        design.data[sourceOffset + 2] !== screenshot.data[targetOffset + 2]
      ) {
        diff += 1;
      }
    }
  }
  return {
    diff,
    matchRate: evaluated === 0 ? 0 : Math.round((100 * (evaluated - diff) * 100) / evaluated) / 100,
  };
};

const evaluateSystemUiEvidence = async (dir, expected, variant) => {
  const expectation = variant.independentSystemUiAlignment;
  const [design, screenshot] = await Promise.all([
    loadRgbRaw(path.join(dir, expected.figmaFrame)),
    loadRgbRaw(path.join(dir, variant.image)),
  ]);
  const measured = measureSystemUiAlignment(
    design,
    screenshot,
    expectation.translation,
    variant.ignoreRegions ?? [],
  );
  return {
    kind: "systemUiAlignment",
    ok:
      measured.matchRate === expectation.matchRate && measured.diff === expectation.diffPixelCount,
    detail: `system UI 除外後の一致率 ${measured.matchRate}%・差分 ${measured.diff} 画素`,
  };
};

const evaluateIndependentEvidence = async (dir, expected, variant) => {
  const checks = [];
  if (variant.independentPixelDiffRatio) {
    checks.push(await evaluatePixelDiffEvidence(dir, expected, variant));
  }
  if (variant.independentTranslation) {
    checks.push(await evaluateTranslationEvidence(dir, variant));
  }
  if (variant.independentSystemUiAlignment) {
    checks.push(await evaluateSystemUiEvidence(dir, expected, variant));
  }
  if (checks.length === 0) return { status: "missing", checks };
  return {
    status: checks.every((check) => check.ok) ? "backed" : "contradicted",
    checks,
  };
};

import { RESIDUAL_FAIL_THRESHOLD } from "./oracle-threshold.mjs";

// しきい値は1箇所に置く。ここと収束の判定で別々に持つと、黙って
// 別々の「正解」を持つことになる。

function oracleVerdict(designPath, screenshotPath, ignoreRegions, strictStrongDiff) {
  const oracleArgs = [ORACLE, "compare", designPath, screenshotPath, ""];
  if (ignoreRegions && ignoreRegions.length > 0) {
    oracleArgs.push(JSON.stringify(ignoreRegions));
  }
  const run = spawnSync(process.execPath, oracleArgs, {
    encoding: "utf8",
  });
  if (run.status !== 0) {
    throw new Error(`oracle failed for ${screenshotPath}: ${run.stderr.trim()}`);
  }
  const result = JSON.parse(run.stdout);
  if (result.sizeMismatch) {
    return { verdict: "fail", residual: null, note: "寸法が違う" };
  }
  // ignoreRegions が全面を覆うと、比べた画素が無いまま残差 0 で pass に見える。
  // 何も比べていないので、合否は判定できなかったものとして扱う。
  if (result.totalPixels - result.correctedMaskedPixelCount <= 0) {
    return { verdict: null, residual: null, note: "比較できる画素が無い (全面がマスク)" };
  }
  // FigDiff 自身も「位置合わせしてから判定する」ので、独立オラクルも
  // 補正後(correctedResidualRate)で判定しないと、位置ズレを含む検体
  // (例: システム UI マスク検体)を無条件に fail 扱いしてしまい、
  // 独立確認として成立しない。
  const residual = result.correctedResidualRate;
  // pixelmatch の知覚しきい値は、文字を太くしただけの小さい強差分を残差へ
  // 載せられない。合成検体では correct がバイト一致なので、captureDevice を持たない
  // 検体では白合成後の強差分 1 画素でも fail とする。実機結込み検体は描画差があり、
  // 通常の残差と system UI 専用の独立計測で見る。
  const strongDiff = strictStrongDiff && result.correctedStrongDiffRatio > 0;
  return {
    verdict: residual > RESIDUAL_FAIL_THRESHOLD || strongDiff ? "fail" : "pass",
    residual,
    strongDiffRatio: result.correctedStrongDiffRatio,
    note: strongDiff ? "白合成後の強差分がある" : "",
  };
}

function collectPairs() {
  return readdirSync(FIXTURE_ROOT)
    .map((name) => path.join(FIXTURE_ROOT, name))
    .filter((dir) => existsSync(path.join(dir, "expected.json")));
}

const rows = [];
let disagreements = 0;
// 検体を 1 件も持たない組は、照合されないまま通ってしまう。fixture-runner.test.ts と
// 同じく 1 件以上を求め、無い組は名前を出して失敗にする。
const emptyPairs = [];

for (const dir of collectPairs()) {
  const expected = JSON.parse(readFileSync(path.join(dir, "expected.json"), "utf8"));
  const designPath = path.join(dir, expected.figmaFrame);
  if (expected.variants.length === 0) {
    emptyPairs.push(expected.pairId ?? path.basename(dir));
  }
  for (const variant of expected.variants) {
    const {
      verdict: pixelOracleVerdict,
      residual,
      strongDiffRatio,
      note: pixelOracleNote,
    } = oracleVerdict(
      designPath,
      path.join(dir, variant.image),
      variant.ignoreRegions,
      variant.captureDevice === undefined,
    );
    // rasterizationTolerance の pass 検体は、別レンダラ同士のラスタライズ差を許して
    // はじめて pass になる。pixelmatch の残差だけではその差と本物の差を分けられない。
    // そのため expected.json の独立計測 (raw 強差分率・raw 平行移動・system UI 帯) を
    // ここで再検査し、裏付けが無いものだけ unjudged として失敗にする。
    // system UI 帯の宣言はラスタライズ差の有無に関係なく実画像へ成り立つ条件なので、
    // rasterizationTolerance を持たない検体でも宣言どおりかを必ず確かめる。
    const rasterizationOnly =
      variant.rasterizationTolerance === true && variant.expectedVerdict === "pass";
    let verdict = pixelOracleVerdict;
    let note = pixelOracleNote;
    let evidenceChecks = [];
    if (rasterizationOnly || variant.independentSystemUiAlignment) {
      const evidence = await evaluateIndependentEvidence(dir, expected, variant);
      evidenceChecks = evidence.checks;
      if (evidence.status === "contradicted") {
        verdict = "fail";
        note = `raw画素の独立裏付けに反する (${evidence.checks
          .filter((check) => !check.ok)
          .map((check) => check.detail)
          .join("; ")})`;
      } else if (rasterizationOnly) {
        if (evidence.status === "backed") {
          // pixelmatch の残差だけでは別レンダラ差と本物の差を分けられない。
          // expected.json に宣言した raw 画素の裏付けが通った時だけ、pass を独立に判定する。
          verdict = "pass";
          note = `raw画素の独立裏付けあり (${evidence.checks.map((check) => check.detail).join("; ")})`;
        } else {
          verdict = null;
          note = "ラスタライズ差を許す pass 検体に独立裏付けが無い";
        }
      } else {
        note = [
          pixelOracleNote,
          `system UI の独立計測を確認 (${evidence.checks.map((check) => check.detail).join("; ")})`,
        ]
          .filter(Boolean)
          .join("; ");
      }
    }
    const unjudged = verdict === null;
    const agrees = unjudged ? null : verdict === variant.expectedVerdict;
    if (agrees === false) {
      disagreements += 1;
    }
    rows.push({
      pair: expected.pairId,
      variant: variant.name,
      expected: variant.expectedVerdict,
      oracle: verdict,
      pixelOracle: pixelOracleVerdict,
      residual,
      strongDiffRatio,
      evidenceChecks,
      agrees,
      note,
    });
  }
}

const unjudgedRows = rows.filter((row) => row.agrees === null);
console.info(
  JSON.stringify(
    { checked: rows.length, unjudged: unjudgedRows.length, disagreements, rows },
    null,
    2,
  ),
);

if (rows.length === 0) {
  console.error("検体が1件も見つからんかった。パスの取り違えを疑う。");
  process.exit(2);
}
if (disagreements > 0) {
  console.error(`独立オラクルと期待合否が ${disagreements} 件食い違った。`);
}
if (unjudgedRows.length > 0) {
  console.error(
    `この物差しで判定できなかった検体が ${unjudgedRows.length} 件ある (pass を独立に裏付けられない): ${unjudgedRows
      .map((row) => `${row.pair}/${row.variant}`)
      .join(", ")}`,
  );
}
if (emptyPairs.length > 0) {
  console.error(`検体を 1 件も持たない組がある: ${emptyPairs.join(", ")}`);
}
if (disagreements > 0 || unjudgedRows.length > 0 || emptyPairs.length > 0) {
  process.exit(1);
}
