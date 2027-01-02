import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import sharp, { type Metadata } from "sharp";
import { z } from "zod";

import {
  captureDeviceScreenshot,
  captureDeviceScrollingScreenshot,
  type CaptureDevice,
} from "@figdiff/mobile-capture";
import {
  buildComparisonHeadline,
  buildSystemBarIgnoreRegions,
  getVerifiedSystemBarTopInset,
  CompareDesignResultSchema,
  ComparisonConditionsInputSchema,
  canonicalizeVerificationContextPayload,
  describeComparisonConditions,
  normalizeVerificationContextPayload,
  type ComparisonConditionsInput,
  type ComparisonConditionsReport,
  type CompletionCriteria,
  type CompletionCriterion,
  detectDynamicRegionsAcrossSamples,
  detectToastBands,
  FIGMA_NODE_NOT_FOUND_MARKER,
  diagnoseComparison,
  formatFrameCandidates,
  isFullPageAgainstShorterCapture,
  normalizeNodeId,
  parseDesignInput,
  rankFrameCandidates,
  PERCEPTIBLE_DELTA_E,
  PERCEPTIBLE_DIFF_CONTRADICTION_RATIO,
  runPreflight,
  selectScoringRegions,
  selfCritique,
  scopeComparisonCampaign,
  type AnchorCheckReport,
  type AnchorRegion,
  type ClusterCollapse,
  type CompareDesignResult,
  type ComparisonDiagnosis,
  type CritiqueNote,
  type ScrollCaptureReport,
  type CropRegion,
  type DiffReport,
  type StructuralAssessment,
  type DiffVerdict,
  type DomElementStyle,
  type FigmaNode,
  type IgnoreRegion,
  type IgnoreRegionConfigEntry,
  type LoopGuardReport,
  type PreflightWarning,
  type FigmaExportReport,
  type FigmaImageExportOptions,
  type ToastBandCandidate,
  type TokenDiffReport,
  type TokenMismatch,
  type VerdictRoute,
  type VerificationContext,
  type VerificationContextPayload,
} from "@figdiff/shared";

import {
  EMPTY_SCREENSHOT_INPUT_MESSAGE,
  resolveSafePath,
  resolveScreenshotInputPath,
} from "../util/path-guard.js";

import {
  buildComparisonSourceKey,
  getRecentComparisons,
  type RecentComparison,
  recordComparison,
} from "./comparison-history.js";
import { recordConvergenceIteration } from "./convergence-history.js";
import { getCropRegionForComparison } from "./crop-region-store.js";
import { createFigmaService, type FigmaService } from "./figma-service.js";
import { getIgnoreRegionConfigForComparison } from "./ignore-region-store.js";
import { compareImages, redactImageBase64ForPublicExport } from "./image-compare-service.js";
import { getLastUsedNode, setLastUsedNode } from "./last-used-node-store.js";
import { recordIterationAndEvaluate } from "./loop-guard-service.js";
import { persistDiffImage } from "./persist-detail.js";
import { blockingMismatches, runTokenDiff } from "./token-diff-service.js";

const FixturePaintSchema = z.object({
  type: z.string(),
  color: z.object({ r: z.number(), g: z.number(), b: z.number(), a: z.number() }).optional(),
  opacity: z.number().optional(),
  visible: z.boolean().optional(),
});

const FixtureFigmaNodeSchema: z.ZodType<FigmaNode> = z.lazy(() =>
  z.object({
    id: z.string(),
    name: z.string(),
    type: z.string(),
    // 落とすと、非表示の子を除く処理がローカル検体の経路だけ効かなくなる。
    visible: z.boolean().optional(),
    children: z.array(FixtureFigmaNodeSchema).default([]),
    absoluteBoundingBox: z
      .object({
        x: z.number(),
        y: z.number(),
        width: z.number(),
        height: z.number(),
      })
      .nullable()
      .optional(),
    absoluteRenderBounds: z
      .object({
        x: z.number(),
        y: z.number(),
        width: z.number(),
        height: z.number(),
      })
      .nullable()
      .optional(),
    // 色まで持てるようにしてある。落とすと fixture 経由の比較が色を見られず、
    // 「色は照合済み」と読める結果を色を見ないまま返すことになる。
    fills: z.array(FixturePaintSchema).default([]),
    strokes: z.array(FixturePaintSchema).default([]),
    strokeWeight: z.number().optional(),
    cornerRadius: z.number().optional(),
    rectangleCornerRadii: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
    effects: z.array(z.object({ type: z.string() })).default([]),
    opacity: z.number().optional(),
    layoutMode: z.string().optional(),
    primaryAxisAlignItems: z.string().optional(),
    counterAxisAlignItems: z.string().optional(),
    paddingLeft: z.number().optional(),
    paddingRight: z.number().optional(),
    paddingTop: z.number().optional(),
    paddingBottom: z.number().optional(),
    itemSpacing: z.number().optional(),
    style: z
      .object({
        fontFamily: z.string().optional(),
        fontSize: z.number().optional(),
        fontWeight: z.number().optional(),
        lineHeightPx: z.number().optional(),
        letterSpacing: z.number().optional(),
        textAlignHorizontal: z.string().optional(),
      })
      .optional(),
    characters: z.string().optional(),
  }),
);

const LocalFixtureSchema = z.object({
  figmaRootNode: FixtureFigmaNodeSchema.optional(),
});

async function loadLocalFixtureNode(designPath: string): Promise<FigmaNode | undefined> {
  // expected.json もパスガードで検証してから読み込む
  const fixturePath = path.join(path.dirname(designPath), "expected.json");

  try {
    const safeFixturePath = await resolveSafePath(fixturePath);
    const raw = await fs.readFile(safeFixturePath, "utf8");
    const parsed = LocalFixtureSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data.figmaRootNode : undefined;
  } catch {
    return undefined;
  }
}

// スクショのデコード/比較を許容する入力ピクセル上限。これを超える入力は
// raw バッファでプロセスを OOM させうるため、比較前に明確なエラーで弾く。
const MAX_DECODE_PIXELS = 40_000_000;

// threshold の既定値を決める比較プロファイル。
// threshold を直接指定した場合はそちらが優先される。
type ComparisonProfile = "strict" | "balanced" | "layout";

const PROFILE_THRESHOLDS: Record<ComparisonProfile, number> = {
  strict: 0.0,
  balanced: 0.1,
  layout: 0.4,
};

function resolveThreshold(
  threshold: number | undefined,
  profile: ComparisonProfile | undefined,
): number {
  if (threshold !== undefined) return threshold;
  if (profile !== undefined) return PROFILE_THRESHOLDS[profile];
  return 0.1;
}

const normalizeDesignBackground = (value: string | undefined): string => {
  const raw = value?.trim().replace(/^#/, "") ?? "FFFFFF";
  const expanded = raw.length === 3 ? raw.replace(/./g, (character) => character.repeat(2)) : raw;
  return /^[0-9a-fA-F]{6}$/.test(expanded) ? `#${expanded.toUpperCase()}` : "#FFFFFF";
};

const buildVerificationContext = (input: VerificationContextPayload): VerificationContext => {
  const normalized = normalizeVerificationContextPayload(input);
  return {
    ...normalized,
    fingerprint: createHash("sha256")
      .update(canonicalizeVerificationContextPayload(normalized))
      .digest("hex"),
  };
};

export interface CompareDesignRunArgs {
  design_source: string;
  campaign_id?: string;
  figma_contents_only?: boolean;
  figma_use_absolute_bounds?: boolean;
  screenshot?: string;
  screenshot_url?: string;
  capture_device?: CaptureDevice;
  capture_device_serial?: string;
  /** capture_device 経路で、1画面に収まらん画面をスクロールしながら撮って繋ぐ。 */
  capture_scroll?: boolean;
  /** ローカルパスの screenshot が1ビューポート撮影であることの明示。 */
  screenshot_single_viewport?: boolean;
  capture_width?: number;
  /**
   * screenshot_url 経路の撮影に使う実機の DPR。指定した値が Playwright の
   * deviceScaleFactor へ渡る（省略時は 1 倍）。実機撮影と画素密度を揃えるための値。
   */
  capture_dpr?: number;
  comparison_conditions?: ComparisonConditionsInput;
  frame_name?: string;
  threshold?: number;
  profile?: ComparisonProfile;
  /**
   * 画素の比較と、構造・色の評価を同じ下地の上で行うために要る。
   * 片方だけ白のままだと、一致率と構造判定が別の絵を見て食い違う。
   */
  design_background?: string;
  project_id?: string;
  mask_system_ui?: boolean;
  /**
   * screenshot_url 経路で、撮るたびに変わる領域を自動でマスクする (既定 true)。
   * 時計・カウンタ・カルーセルが毎回差分に計上されると、自走ループが収束しない。
   */
  auto_mask_dynamic?: boolean;
  /**
   * screenshot_url + Figma URL の組み合わせで、色と文字を値のまま突き合わせる (既定 true)。
   * 画素経路と違いアンチエイリアスの影響を受けないので、色と文字はこちらを合否の根拠にする。
   * 対応付けできない割合が高いときは自動で画素経路へ戻す。
   */
  token_diff?: boolean;
  // 既知の意図的差分マスク。compare 結果から除外される。
  // 座標系は cropRegion 適用後 (= screenshot ピクセル座標)。
  ignore_regions?: IgnoreRegion[];
  // 同幅・異高の入力で位置整合を検査する宣言アンカー。
  // 座標は design_source 画像のピクセル座標。
  anchors?: AnchorRegion[];
  // 採点領域ごとの局所平行移動の許容上限 (px)。opt-in: 未指定時は 1px の
  // 座標差でも従来どおり FAIL を維持する (designdiff#230)。
  local_alignment_tolerance_px?: number;
  // same-token-rasterization 分類を合否に効かせるかの opt-in。
  // 既定では分類は証拠として残るだけで採点を変えない (designdiff#230)。
  rasterization_tolerance?: boolean;
}

export interface CompareDesignRunOutput {
  parsedDesignSource: ReturnType<typeof parseDesignInput>;
  result: CompareDesignResult;
  /**
   * 比較対象 (Figma ノード / ローカル画像) を指す鍵。comparisonId は毎回変わるので、
   * 「同じ対象への連続した修正」をまとめるにはこちらが要る。
   */
  sourceKey: string;
}

async function resolveNodeId(
  figmaService: FigmaService,
  fileKey: string,
  nodeId: string | undefined,
  frameName: string | undefined,
  targetWidth: number | undefined,
  targetHeight: number | undefined,
): Promise<string> {
  if (nodeId) {
    return nodeId;
  }

  const frames = await figmaService.getFrames(fileKey);
  // 実コンテンツらしいフレーム (撮影幅一致・ページらしい形) を上位に並べた候補一覧。
  // 正常解決時には不要なので、エラー時にのみ生成する。
  const buildGuidance = (): string =>
    formatFrameCandidates(rankFrameCandidates(frames, targetWidth, targetHeight), targetWidth);

  if (frameName) {
    const matches = frames.filter((entry) => entry.name.toLowerCase() === frameName.toLowerCase());
    if (matches.length === 0) {
      throw new Error(`Frame "${frameName}" not found.\n\n${buildGuidance()}`);
    }
    if (matches.length > 1) {
      throw new Error(
        `Ambiguous frame name "${frameName}": ${matches.length} frames match. Use node-id in the URL to disambiguate. Matches: ${matches.map((f) => `${f.id} (${f.width}x${f.height})`).join(", ")}`,
      );
    }
    return matches[0].id;
  }

  const ranked = rankFrameCandidates(frames, targetWidth, targetHeight);
  if (ranked.length === 0) {
    throw new Error(`No frame specified and no frames found in the file.\n\n${buildGuidance()}`);
  }
  const autoSelected = ranked[0];
  const widthDiff =
    targetWidth !== undefined ? Math.abs(autoSelected.width - targetWidth) : undefined;
  const deviationNote = widthDiff !== undefined && widthDiff > 10 ? ` (幅差 ${widthDiff}px)` : "";
  console.error(
    `[compare_design] node-id未指定のため幅${targetWidth ?? "不明"}pxに最も近い "${autoSelected.name}" (${autoSelected.id}) を自動選択${deviationNote}`,
  );
  return autoSelected.id;
}

const wholeImageStructureCriterion = (assessment: StructuralAssessment | undefined) => ({
  required: assessment?.passThreshold ?? 0.95,
  current: assessment?.score ?? 0,
  status:
    assessment?.verdict === "pass"
      ? ("PASS" as const)
      : assessment?.verdict === "fail"
        ? ("FAIL" as const)
        : ("UNCERTAIN" as const),
  blocking: false,
  note: assessment?.rationale ?? "Not evaluated: whole-image structure is unavailable.",
});

const conditionsReviewCriterion = (report?: ComparisonConditionsReport): CompletionCriterion => ({
  required: 1,
  current: report?.status === "compatible" ? 1 : 0,
  status: report?.status === "compatible" ? "PASS" : "UNCERTAIN",
  blocking: report?.status === "mismatch",
  note: report?.message ?? "撮影条件は未確認です。",
});

const buildTokenReviewCriterion = (
  tokenDiff: TokenDiffReport | undefined,
  tokenBlockingCount: number,
): CompletionCriterion => {
  if (!tokenDiff) {
    return {
      required: 0,
      current: 0,
      status: "UNCERTAIN",
      blocking: false,
      note: "Not evaluated: token comparison needs both a Figma node tree and a FigDiff-captured URL.",
    };
  }
  if (!tokenDiff.reliable) {
    return {
      required: 0,
      current: tokenBlockingCount,
      status: "UNCERTAIN",
      blocking: tokenBlockingCount > 0,
      note: `Not used as evidence. ${tokenDiff.demotionReason ?? ""}`.trim(),
    };
  }
  return {
    required: 0,
    current: tokenBlockingCount,
    status: tokenBlockingCount === 0 ? "PASS" : "FAIL",
    blocking: tokenBlockingCount > 0,
    note:
      tokenBlockingCount === 0
        ? `Colour and typography values match across ${tokenDiff.matchedNodeCount} nodes (${tokenDiff.checkedPropertyCount} properties).`
        : `${tokenBlockingCount} colour/typography values differ from the design. These are exact values, not perceptual guesses.`,
  };
};

const declaredCoordinates = (side: ComparisonConditionsInput["design"]) =>
  side && Object.values(side).some((value) => value !== undefined) ? side : undefined;

function buildCompletionCriteria(
  matchRate: number,
  diffPixelCount: number,
  regionCount: number,
  structuralVerdict: DiffVerdict,
  structuralRationale: string | undefined,
  perceptibleDiffRatio: number | undefined,
  tokenDiff: TokenDiffReport | undefined,
  anchorCheck: AnchorCheckReport | undefined,
  structuralAssessment: StructuralAssessment | undefined,
  comparisonConditions: ComparisonConditionsReport | undefined,
): CompletionCriteria {
  // inconclusive を FAIL と書くと「直せば PASS になる」と読まれる。実際は
  // 判定の確からしさが足りていない状態なので、status も UNCERTAIN で揃える。
  const structuralStatus =
    structuralVerdict === "pass"
      ? "PASS"
      : structuralVerdict === "inconclusive"
        ? "UNCERTAIN"
        : "FAIL";
  const pixelsAgreeWithPass = !isPassContradictedByPixels(structuralVerdict, perceptibleDiffRatio);
  const tokenBlocking = tokenDiff ? blockingMismatches(tokenDiff) : [];

  return {
    conditionsReview: conditionsReviewCriterion(comparisonConditions),
    wholeImageStructure: wholeImageStructureCriterion(structuralAssessment),
    structuralReview: {
      required: 1,
      current: structuralVerdict === "pass" ? 1 : 0,
      status: structuralStatus,
      blocking: true,
      note:
        structuralVerdict === "inconclusive"
          ? "Aggregate visual verdict is inconclusive; treat this as not complete and ask for review."
          : (structuralRationale ??
            "Aggregate visual verdict including local issues and color from diffReport.aggregateVerdict."),
    },
    consistencyReview: {
      required: PERCEPTIBLE_DIFF_CONTRADICTION_RATIO,
      current: perceptibleDiffRatio ?? 0,
      status: pixelsAgreeWithPass ? "PASS" : "UNCERTAIN",
      blocking: !pixelsAgreeWithPass,
      note: pixelsAgreeWithPass
        ? perceptibleDiffRatio === undefined
          ? "Not evaluated: the contradiction check only applies to a passing structural review."
          : "Structural review and the perceptible-difference evidence agree."
        : `Structural review says pass, yet ${formatPerceptibleDiffPercent(perceptibleDiffRatio)} of pixels differ visibly (CIEDE2000 above ${PERCEPTIBLE_DELTA_E}); the limit is ${Math.round(PERCEPTIBLE_DIFF_CONTRADICTION_RATIO * 100)}%. One of the two is wrong, so this comparison is routed to human review instead of reporting PASS.`,
    },
    // 色と文字は値そのもので比べられる。使えたときはこれが色の正本になり、
    // 使えなかったときは「見ていない」と分かるように理由を残す。
    tokenReview: buildTokenReviewCriterion(tokenDiff, tokenBlocking.length),
    // anchors を宣言しない比較では行自体を出さない。
    ...(anchorCheck === undefined
      ? {}
      : {
          anchorReview: {
            required: 0,
            current: anchorCheck.anchors.filter((anchor) => anchor.status !== "pass").length,
            status: anchorCheck.evaluated
              ? anchorCheck.verdict === "pass"
                ? "PASS"
                : "FAIL"
              : "UNCERTAIN",
            blocking: anchorCheck.evaluated && anchorCheck.verdict === "fail",
            note: anchorCheck.evaluated
              ? anchorCheck.verdict === "pass"
                ? `All ${anchorCheck.anchors.length} declared layout anchors hold their position rule.`
                : `${anchorCheck.anchors.filter((anchor) => anchor.status !== "pass").length} of ${anchorCheck.anchors.length} declared layout anchors violate their position rule.`
              : `Anchor check could not run. ${anchorCheck.reason ?? ""}`.trim(),
          },
        }),
    matchRate: {
      required: 100,
      current: matchRate,
      status: matchRate >= 100 ? "PASS" : "FAIL",
      blocking: false,
      note: "Reference metric only. Do not use matchRate% as the completion gate.",
    },
    diffPixelCount: {
      required: 0,
      current: diffPixelCount,
      status: structuralStatus === "PASS" || diffPixelCount === 0 ? "PASS" : "FAIL",
      blocking: false,
      note: "Reference metric. Structural SSIM review is the blocking gate.",
    },
    remainingIssues: {
      required: 0,
      current: regionCount,
      // blocking が true のとき行が PASS を報告すると status と矛盾する。
      // status は blocking ゲート (構造判定) に合わせ、regionCount===0 の
      // ショートカットは構造が PASS のときだけ効かせる。
      status: structuralStatus === "PASS" ? "PASS" : "FAIL",
      blocking: structuralStatus !== "PASS",
      note: "Blocking only while structural SSIM review has not passed.",
    },
  };
}

// アンカー違反を人が読める1行にする。合否の根拠が画素ではなく宣言規則なので、
// 違反したアンカーの期待位置と実位置をそのまま並べる。
const buildAnchorFailureSummary = (anchorCheck: AnchorCheckReport): string => {
  const failing = anchorCheck.anchors.filter((anchor) => anchor.status !== "pass");
  const head = failing
    .slice(0, 3)
    .map((anchor) => {
      const name = anchor.label ?? `(${anchor.region.x},${anchor.region.y})`;
      if (anchor.status === "unmatched") {
        return `${name} (${anchor.mode}) がスクリーンショット内で同定できない`;
      }
      return `${name} (${anchor.mode}) が期待 y=${anchor.expectedY} に対し y=${anchor.matchedY} (ズレ ${anchor.offsetPx}px)`;
    })
    .join(" / ");
  const rest = failing.length > 3 ? ` ほか ${failing.length - 3} 件` : "";
  return `縦位置アンカーが ${failing.length} 件違反しています: ${head}${rest}。`;
};

function resolveStructuralVerdict(
  diffReport: DiffReport | undefined,
  diffPixelCount: number,
): { verdict: DiffVerdict; rationale: string | undefined } {
  if (diffReport) {
    return {
      verdict: diffReport.aggregateVerdict,
      rationale: diffReport.rationale,
    };
  }

  return {
    verdict: diffPixelCount === 0 ? "pass" : "fail",
    rationale: "diffReport unavailable; fell back to exact pixel diff.",
  };
}

// 設定ミス (空フレーム / 激しいアスペクト潰れ / 誤フレーム) が疑われる比較は、
// 構造判定が pass でも fail でも信用できない。信用できる計器の条件は
// 「自信が無いとき嘘の PASS/FAIL を出さず UNCERTAIN と正直に申告する」こと。
// likelyMisconfig と構造判定 inconclusive は判定の確からしさ自体が欠けた状態
// なので、PASS/FAIL ではなく UNCERTAIN に倒して人間レビューへ回す。
type CompareStatus = "PASS" | "FAIL" | "UNCERTAIN";

// 判定器が pass と言っているのに、画面の大半が目に見えて違う。どちらかが嘘なので
// PASS を出さず人間レビューへ回す。
//
// 証拠に matchRate は使わない。matchRate は pixelmatch の threshold と profile に
// 依存するため、strict profile では描画エンジン差の 1/255 のブレでも「違う画素」に
// 数えられ、正しい実装まで人間レビューへ送ってしまう。判定側の都合で動く数字を
// 判定の審判に据えると、結局は自己認証になる (Codex 指摘)。
//
// 代わりに perceptibleDiffRatio を使う。ΔE2000 が知覚の境目 (2) を超えた画素の
// 割合で、threshold にも profile にも依存しない。1段の量子化ノイズ (ΔE≈0.3) は
// はじめから数に入らない。
//
// 半分を境にするのは、平均 ΔE では拾えない形を拾うため。広い無変化領域が平均を
// 押し下げると、画面の過半が目に見えて違っていても mean は閾値 2 を下回る。

function isPassContradictedByPixels(
  structuralVerdict: DiffVerdict,
  perceptibleDiffRatio: number | undefined,
): boolean {
  if (structuralVerdict !== "pass") return false;
  if (typeof perceptibleDiffRatio !== "number") return false;
  return perceptibleDiffRatio > PERCEPTIBLE_DIFF_CONTRADICTION_RATIO;
}

function formatPerceptibleDiffPercent(perceptibleDiffRatio: number | undefined): string {
  return `${Math.round((perceptibleDiffRatio ?? 0) * 100)}%`;
}

function buildPixelContradictionNextAction(perceptibleDiffRatio: number | undefined): string {
  return `構造判定は pass ですが、画面の ${formatPerceptibleDiffPercent(perceptibleDiffRatio)} が目に見えて違います。判定と証拠が食い違っているため、自動修正を続けず現状を人間に報告してください。`;
}

function buildPixelContradictionSuggestion(perceptibleDiffRatio: number | undefined): string {
  return `構造判定と画素の証拠が矛盾しています (目に見える差 ${formatPerceptibleDiffPercent(perceptibleDiffRatio)})。比較対象のフレーム / crop / 撮影条件が正しいかを人間が確認してください。`;
}

function buildStatus(
  structuralVerdict: DiffVerdict,
  likelyMisconfig: boolean,
  perceptibleDiffRatio: number | undefined,
  tokenDiffBlockingCount: number,
  aspectMismatchInconclusive: boolean,
  anchorCheckFailed: boolean,
  anchorCheckUncertain: boolean,
): CompareStatus {
  if (likelyMisconfig) {
    return "UNCERTAIN";
  }
  // 設計の方が縦に長い時、比較前に設計を縮めて重ねとる。縮めた後の画素差は
  // 「実装が違う」と「撮影範囲が足りん」を区別できん。診断側も
  // 「通常の実装差分とは限りません」と言うとるので、FAIL と言い切らん。
  if (aspectMismatchInconclusive) {
    return "UNCERTAIN";
  }
  if (structuralVerdict === "inconclusive") {
    return "UNCERTAIN";
  }
  if (isPassContradictedByPixels(structuralVerdict, perceptibleDiffRatio)) {
    return "UNCERTAIN";
  }
  // 宣言アンカーの位置規則違反は、画素が偶然一致していても
  // レイアウト意図を満たしていないという決定的な証拠。
  if (anchorCheckFailed) {
    return "FAIL";
  }
  // 色や文字の大きさは値の事実であって、見た目の近さの問題ではない。
  // 画素が近いと言っても、使っている値が違うなら実装は仕様どおりではない。
  // 逆向き (token-diff が一致 → PASS) には効かせない。値が合っていても
  // 配置が崩れていることはあり、そちらは画素経路の担当。
  if (tokenDiffBlockingCount > 0) {
    return "FAIL";
  }
  // 宣言されたのに評価できなかったアンカー検査は「確認済み」ではない。
  // fail-closed の方針どおり、確からしい FAIL よりは弱いが PASS も出さず人へ回す。
  if (anchorCheckUncertain) {
    return "UNCERTAIN";
  }
  return structuralVerdict === "pass" ? "PASS" : "FAIL";
}

/**
 * 色・文字の値による突合を、失敗しても比較全体を巻き込まない形で回す。
 * 材料が揃わないとき (手渡し PNG / Figma ノードが無い) は undefined を返し、
 * 呼び出し側はそのまま画素経路だけで判定する。
 */
function runTokenDiffSafely(
  figmaRootNode: FigmaNode | undefined,
  domStyles: readonly DomElementStyle[] | undefined,
  screenshotWidth: number | undefined,
): TokenDiffReport | undefined {
  if (!figmaRootNode || !domStyles || domStyles.length === 0) return undefined;
  if (typeof screenshotWidth !== "number" || screenshotWidth <= 0) return undefined;
  try {
    return runTokenDiff({ figmaRootNode, domStyles, screenshotWidth });
  } catch (error) {
    console.warn(
      `[compare-design] 色・文字の値による突合に失敗しました: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return undefined;
  }
}

/** token-diff の結果を人が読む1行にする。 */
function buildTokenDiffSummary(
  report: TokenDiffReport,
  blocking: readonly TokenMismatch[],
): string {
  if (!report.reliable) {
    return `色・文字の値による判定は使いませんでした。${report.demotionReason ?? ""}`.trim();
  }
  if (blocking.length === 0) {
    return `色・文字の値は ${report.matchedNodeCount} ノード / ${report.checkedPropertyCount} 項目を突き合わせ、食い違いはありませんでした。`;
  }
  const head = blocking
    .slice(0, 3)
    .map(
      (mismatch) =>
        `${mismatch.nodeName} の ${mismatch.property} が ${mismatch.designValue} ではなく ${mismatch.implValue}`,
    )
    .join(" / ");
  const rest = blocking.length > 3 ? ` ほか ${blocking.length - 3} 件` : "";
  return `色・文字の値が ${blocking.length} 件食い違っています: ${head}${rest}。`;
}

// diff 画像を永続化すべきかを status 起点で判定する。FAIL のときは matchRate が
// 100 に丸まり diffPixelCount が 0 でも証拠画像を残す。pixel メトリクスだけで
// ゲートすると、構造判定や misconfig 由来の FAIL で diff 画像が欠落する。
function shouldPersistDiffImage(
  status: CompareStatus,
  structuralVerdict: DiffVerdict,
  matchRate: number,
  diffPixelCount: number,
): boolean {
  return status !== "PASS" || structuralVerdict !== "pass" || matchRate < 100 || diffPixelCount > 0;
}

export function buildTargetNodeIds(
  diffReport: DiffReport | undefined,
  diffRegions: CompareDesignResult["diffRegions"],
  limit = 5,
): string[] {
  if (limit <= 0) {
    return [];
  }

  const candidates: string[] = [];

  const rankedRegionScores = [...(diffReport?.regionScores ?? [])]
    // 比較対象そのものの行は全部の子を覆う。並べると、上限5件の枠を奪って
    // 本当に崩れている子が案内から落ちる。
    .filter((score) => score.scope !== "root")
    .filter((score) => typeof score.figmaNodeId === "string" && score.figmaNodeId.length > 0)
    .sort((a, b) => a.structure - b.structure);

  for (const score of rankedRegionScores) {
    if (score.figmaNodeId) candidates.push(score.figmaNodeId);
    // 重なりでまとめた下側の層も直し先の候補に入れる。半透明や部分的な塗りだと
    // 手前の層だけを直しても画面が変わらないことがある。
    for (const overlappingNodeId of score.overlappingNodeIds ?? []) {
      candidates.push(overlappingNodeId);
    }
  }

  for (const region of diffRegions) {
    for (const nodeId of region.nearbyNodeIds) {
      if (nodeId.length > 0) {
        candidates.push(nodeId);
      }
    }
  }

  return [...new Set(candidates)].slice(0, limit);
}

function buildNextAction(
  structuralVerdict: DiffVerdict,
  regionCount: number,
  targetNodeIds: string[],
  clusterCollapse?: ClusterCollapse,
): string {
  // 分割できなかった回に「N箇所を確認せよ」と言うと、位置の手がかりを持たない
  // タイルの数だけ修正箇所があるように読める。先に前提の確認へ回す。
  if (clusterCollapse) {
    const checks = clusterCollapse.checks.map((check, index) => `${index + 1}. ${check}`).join(" ");
    return `${clusterCollapse.message} ${checks}`;
  }

  if (structuralVerdict === "pass") {
    return "構造SSIM判定はPASSです。matchRate%は参考値として扱い、差分画像に重大な崩れがないことを確認して完了してください。";
  }

  if (structuralVerdict === "inconclusive") {
    return "構造SSIM判定はinconclusiveです。完成扱いにせず、diff画像をレイアウト・色・文字・余白の観点で人手確認してください。";
  }

  if (targetNodeIds.length === 0) {
    return `inspect_node を使って ${regionCount} 箇所の diffRegions の詳細を確認し、CSSを修正してください。修正後は再度 compare_design で検証してください。`;
  }

  return `inspect_node を使って ${regionCount} 箇所の diffRegions の詳細を確認してください。まず ${targetNodeIds.join(" -> ")} の順で確認し、CSSを修正したら再度 compare_design で検証してください。`;
}

function buildSuggestion(
  structuralVerdict: DiffVerdict,
  matchRate: number,
  regionCount: number,
): string {
  if (structuralVerdict === "pass") {
    return `構造SSIM判定はPASSです。matchRate ${matchRate.toFixed(2)}% は参考値で、完成ゲートではありません。`;
  }
  if (structuralVerdict === "inconclusive") {
    return `matchRate ${matchRate.toFixed(2)}% だけでは判断できません。diff画像を構造レベルでレビューしてください。`;
  }
  if (matchRate >= 95) {
    return `matchRateは高いですが、構造SSIM判定はFAILです。局所的な粗を${regionCount}箇所確認してください。`;
  }
  return `大きな差分が${regionCount}箇所あります。inspect_nodeで各差分領域を確認し、修正してください。`;
}

// nodeId も frame_name も未指定のとき、前回使用ノードをフォールバックとして返す。
async function resolveLastUsedFallback(
  args: CompareDesignRunArgs,
  fileKey: string,
): Promise<{
  fallbackNodeId: string | undefined;
  lastUsedNodeNote: string | undefined;
}> {
  if (!args.project_id || args.frame_name) {
    return { fallbackNodeId: undefined, lastUsedNodeNote: undefined };
  }
  let lastUsed: Awaited<ReturnType<typeof getLastUsedNode>>;
  try {
    lastUsed = await getLastUsedNode(args.project_id, fileKey);
  } catch (error) {
    console.warn(
      "[compare_design] last-used node fetch failed, skipping fallback:",
      error instanceof Error ? error.message : error,
    );
    return { fallbackNodeId: undefined, lastUsedNodeNote: undefined };
  }
  if (!lastUsed) {
    return { fallbackNodeId: undefined, lastUsedNodeNote: undefined };
  }
  const normalizedNodeId = normalizeNodeId(lastUsed.nodeId);
  const note = lastUsed.nodeName
    ? `前回使用したノード "${lastUsed.nodeName}" (${normalizedNodeId}) を自動使用しました。`
    : `前回使用したノード ${normalizedNodeId} を自動使用しました。`;
  return { fallbackNodeId: normalizedNodeId, lastUsedNodeNote: note };
}

// blank_frame 警告が出たとき、フレーム候補一覧を suggestedFix に付与する。
async function enhanceBlankFrameWarning(
  warnings: PreflightWarning[],
  fileKey: string,
  screenWidth: number | undefined,
  screenHeight: number | undefined,
): Promise<PreflightWarning[]> {
  if (!warnings.some((w) => w.code === "blank_frame")) {
    return warnings;
  }
  try {
    const figmaService = await createFigmaService();
    const frames = await figmaService.getFrames(fileKey);
    const candidateText = formatFrameCandidates(
      rankFrameCandidates(frames, screenWidth, screenHeight),
      screenWidth,
    );
    return warnings.map((w) =>
      w.code === "blank_frame"
        ? {
            ...w,
            suggestedFix: `コンテンツを持つフレームを選択してください:\n${candidateText}`,
          }
        : w,
    );
  } catch {
    // フレーム一覧の取得失敗は非致命的。基本の警告メッセージのみで続行する。
    return warnings;
  }
}

// 設定ミスの可能性が高い場合、CSS修正ではなくセットアップ修正へ誘導する。
// tool description が nextAction に従うよう指示しているため、誤った CSS 修正に
// 進ませないよう診断結果で nextAction を上書きする。
function buildMisconfigNextAction(diagnosis: ComparisonDiagnosis): string {
  const top = diagnosis.rankedCauses[0];
  const fix = top
    ? top.suggestedFix
    : "設定（capture_width / crop region / node-id）を見直してください。";
  return `⚠️ セットアップ問題の可能性が高いです。CSS修正の前に、まず設定を見直してください: ${fix} 解消後に再度 compare_design で検証してください。`;
}

function buildDiagnosisNextAction(diagnosis: ComparisonDiagnosis): string | undefined {
  const aspectCause = diagnosis.rankedCauses.find((cause) => cause.code === "aspect_mismatch");
  if (!aspectCause) {
    return undefined;
  }
  return `${aspectCause.suggestedFix} ${diagnosis.headline}`;
}

// fallbackNodeId は last-used node フォールバックから来る可能性がある。
// screenshot_url 撮影前に解決しておくことで、フレームの実幅を capture_width に使える。
interface ResolvedScreenshot {
  screenshotPath: string;
  /** 動的コンテンツ検出用の追加サンプル。FigDiff 自身が URL を撮ったときだけ得られる。 */
  dynamicSamplePaths?: string[];
  /**
   * 実装が実際に使っている色・文字の値。FigDiff 自身が URL を撮ったときだけ得られる。
   * 手渡しの PNG や実機スクショからは取れないので、その場合は画素経路だけで判定する。
   */
  domStyles?: DomElementStyle[];
  /** capture_scroll でスクロール結合したときだけ入る。 */
  scrollCapture?: ScrollCaptureReport;
}

async function resolveScreenshotPath(
  args: CompareDesignRunArgs,
  fallbackNodeId?: string,
): Promise<ResolvedScreenshot> {
  const screenshotSources = [
    args.screenshot && args.screenshot.trim() !== "" ? "screenshot" : undefined,
    args.screenshot_url ? "screenshot_url" : undefined,
    args.capture_device ? "capture_device" : undefined,
  ].filter((source): source is string => Boolean(source));
  if (screenshotSources.length > 1) {
    throw new Error(
      `Specify exactly one of screenshot, screenshot_url, or capture_device (received: ${screenshotSources.join(
        ", ",
      )}).`,
    );
  }

  if (args.capture_device_serial !== undefined && args.capture_device !== "android") {
    throw new Error("capture_device_serial requires capture_device: android.");
  }

  if (args.capture_scroll === true && !args.capture_device) {
    throw new Error(
      "capture_scroll は capture_device と一緒に指定してください。端末をスクロールしながら撮る指定なので、撮る端末が要ります。",
    );
  }

  if (args.capture_device) {
    if (args.capture_scroll !== true) {
      return {
        screenshotPath: await captureDeviceScreenshot({
          device: args.capture_device,
          ...(args.capture_device_serial !== undefined
            ? { deviceSerial: args.capture_device_serial }
            : {}),
        }),
      };
    }
    // 1画面に収まらん画面は、1枚撮っただけでは比較の単位が合わん。
    // スクロールしながら撮って縦長1枚へ繋ぐ。何枚繋いだか、下端まで届いたかを
    // 一緒に返さんと、途中までの画像を完全な1枚として扱ってしまう。
    const outcome = await captureDeviceScrollingScreenshot({
      device: args.capture_device,
      ...(args.capture_device_serial !== undefined
        ? { deviceSerial: args.capture_device_serial }
        : {}),
    });
    return {
      screenshotPath: outcome.screenshotPath,
      scrollCapture: {
        captureCount: outcome.captureCount,
        stitchedWidth: outcome.width,
        stitchedHeight: outcome.height,
        viewportWidth: outcome.viewportWidth,
        viewportHeight: outcome.viewportHeight,
        fixedHeaderHeight: outcome.fixedHeaderHeight,
        fixedFooterHeight: outcome.fixedFooterHeight,
        overlaps: outcome.overlaps,
        reachedBottom: outcome.reachedBottom,
        truncatedAtCaptureLimit: outcome.truncatedAtCaptureLimit,
        didNotScroll: outcome.didNotScroll,
        startedAtTop: outcome.startedAtTop,
        notes: outcome.notes,
      },
    };
  }

  if (!args.screenshot_url) {
    if (args.screenshot === undefined) {
      const receivedArguments = Object.keys(args).join(", ");
      throw new Error(
        `screenshot が指定されていません。受け取った引数: ${receivedArguments || "なし"}。画像のパスは screenshot に渡してください（screenshot_url / capture_device も可）。`,
      );
    }
    if (args.screenshot.trim() === "") {
      throw new Error(EMPTY_SCREENSHOT_INPUT_MESSAGE);
    }
    return {
      screenshotPath: await resolveScreenshotInputPath(args.screenshot),
    };
  }

  const { captureUrl } = await import("./capture-service.js");
  const parsedDesignSource = parseDesignInput(args.design_source);
  let captureWidth = args.capture_width;
  if (!captureWidth && parsedDesignSource.type === "figma_url") {
    try {
      const figmaService = await createFigmaService();
      const frames = await figmaService.getFrames(parsedDesignSource.fileKey);
      const effectiveNodeId =
        parsedDesignSource.nodeId ?? (fallbackNodeId ? normalizeNodeId(fallbackNodeId) : undefined);
      const frameName = args.frame_name?.toLowerCase();
      const matched =
        (effectiveNodeId ? frames.find((f) => f.id === effectiveNodeId) : undefined) ??
        (frameName ? frames.find((f) => f.name.toLowerCase() === frameName) : undefined);
      captureWidth = matched?.width;
    } catch {
      // proceed with default width
    }
  }
  // 動的コンテンツの自動検出は FigDiff 自身が撮ったときだけ可能。手渡しの PNG では
  // 「同じページの2連写」を作れないため、この経路に限る。
  const detectDynamic = args.auto_mask_dynamic !== false;
  const captured = await captureUrl(args.screenshot_url, {
    width: captureWidth ?? 1440,
    detectDynamic,
    // 色と文字は画素より値で比べたほうが正確。撮れるときは必ず採取しておく。
    collectDomStyles: args.token_diff !== false,
    // 未指定のときはキーごと渡さん。既存呼び出し (capture_dpr 非対応の経路) と
    // 同じオプション形状を保ち、撮影側の既定 1 に任せる。
    ...(args.capture_dpr !== undefined ? { deviceScaleFactor: args.capture_dpr } : {}),
  });
  return {
    screenshotPath: captured.screenshotPath,
    dynamicSamplePaths: captured.dynamicSamplePaths,
    domStyles: captured.domStyles,
  };
}

/** 候補がいずれかのマスクへ完全に収まっているか。 */
function isCoveredBy(
  candidate: { x: number; y: number; width: number; height: number },
  regions: readonly IgnoreRegion[],
): boolean {
  return regions.some(
    (region) =>
      candidate.x >= region.x &&
      candidate.y >= region.y &&
      candidate.x + candidate.width <= region.x + region.width &&
      candidate.y + candidate.height <= region.y + region.height,
  );
}

/**
 * 実機スクショに写り込む帯 (開発時のトースト等) をマスク候補として拾う。
 * 自動では適用しない。画素だけではトーストと正しい暗色帯を区別できないため、
 * 提案に留めて採否は人とループの判断に委ねる。
 */
async function detectToastBandCandidates(
  screenshotPath: string,
  enabled: boolean,
  alreadyMasked: readonly IgnoreRegion[],
): Promise<ToastBandCandidate[]> {
  if (!enabled) return [];
  try {
    const { data, info } = await sharp(screenshotPath)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    // 既にマスク済みの帯 (OSのステータスバー等) を候補に出すと、
    // 同じ場所を二重に提案することになって読み手が混乱する。
    return detectToastBands(data, info.width, info.height).filter(
      (candidate) => !isCoveredBy(candidate, alreadyMasked),
    );
  } catch (error) {
    console.warn(
      `[compare-design] トースト帯の検出に失敗しました: ${error instanceof Error ? error.message : String(error)}`,
    );
    return [];
  }
}

/**
 * 動的領域は crop 前の生スクショ座標で出る。ignore_regions の座標系は crop 適用後
 * なので、crop の原点ぶん平行移動して crop 矩形でクリップする。はみ出したものは捨てる。
 */
export function shiftRegionsIntoCropSpace(
  regions: readonly IgnoreRegion[],
  cropRegion: CropRegion | undefined,
): IgnoreRegion[] {
  if (cropRegion === undefined) return [...regions];
  const shifted: IgnoreRegion[] = [];
  for (const region of regions) {
    const left = Math.max(region.x, cropRegion.x);
    const top = Math.max(region.y, cropRegion.y);
    const right = Math.min(region.x + region.width, cropRegion.x + cropRegion.width);
    const bottom = Math.min(region.y + region.height, cropRegion.y + cropRegion.height);
    if (right <= left || bottom <= top) continue;
    shifted.push({
      x: left - cropRegion.x,
      y: top - cropRegion.y,
      width: right - left,
      height: bottom - top,
      label: region.label,
    });
  }
  return shifted;
}

/**
 * 2連写を突き合わせて、撮るたびに変わる領域をマスク候補として返す。
 * 検出に失敗しても比較そのものは続ける。ここで落とすと、動的要素のある
 * ページの比較が丸ごとできなくなり、元の問題より悪くなる。
 */
async function detectDynamicIgnoreRegions(
  screenshotPath: string,
  samplePaths: string[] | undefined,
): Promise<IgnoreRegion[]> {
  if (samplePaths === undefined || samplePaths.length === 0) return [];
  try {
    const base = await sharp(screenshotPath)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const samples = await Promise.all(
      samplePaths.map((p) => sharp(p).ensureAlpha().raw().toBuffer({ resolveWithObject: true })),
    );
    // 寸法が揃わないものは同一ページの連写ではない。混ぜると誤検出になるので落とす。
    const usable = samples
      .filter(
        (sample) =>
          sample.info.width === base.info.width && sample.info.height === base.info.height,
      )
      .map((sample) => sample.data);
    if (usable.length === 0) return [];
    const regions = detectDynamicRegionsAcrossSamples(
      base.data,
      usable,
      base.info.width,
      base.info.height,
    );
    return regions.map((region) => ({ ...region, label: "auto:dynamic" }));
  } catch (error) {
    console.warn(
      `[compare-design] 動的コンテンツの検出に失敗しました: ${error instanceof Error ? error.message : String(error)}`,
    );
    return [];
  }
}

async function resolveDesignAssets(
  parsedDesignSource: ReturnType<typeof parseDesignInput>,
  frameName: string | undefined,
  targetWidth: number | undefined,
  targetHeight: number | undefined,
  fallbackNodeId?: string,
  exportOptions?: FigmaImageExportOptions,
): Promise<{
  designBase64: string;
  figmaExport?: FigmaExportReport;
  figmaRootNode: FigmaNode | undefined;
  resolvedNodeId: string | undefined;
  // ノードが今の Figma に無かった時だけ入る。画像はキャッシュから出るので、
  // ここを落とすと「消えた設計と比べた」ことが結果から分からんくなる。
  missingNodeId: string | undefined;
}> {
  if (parsedDesignSource.type === "figma_url") {
    const figmaService = await createFigmaService();
    // nodeId が未指定のとき、前回使用ノードのフォールバックを試みる。
    const effectiveNodeId =
      parsedDesignSource.nodeId ?? (fallbackNodeId ? normalizeNodeId(fallbackNodeId) : undefined);
    const resolvedNodeId = await resolveNodeId(
      figmaService,
      parsedDesignSource.fileKey,
      effectiveNodeId,
      frameName,
      targetWidth,
      targetHeight,
    );
    let figmaRootNode: FigmaNode | undefined;
    let missingNodeId: string | undefined;
    try {
      figmaRootNode = await figmaService.getNodeDetails(
        parsedDesignSource.fileKey,
        resolvedNodeId,
        undefined,
        parsedDesignSource.version,
      );
    } catch (nodeError) {
      const message = nodeError instanceof Error ? nodeError.message : String(nodeError);
      console.error("[compare_design] node details fetch failed, proceeding without:", message);
      // 「今の Figma に無い」と「一時的に取れんかった」を分ける。前者は
      // キャッシュ画像で比較が成立してしまうので、結果へ出さんとあかん。
      if (message.includes(FIGMA_NODE_NOT_FOUND_MARKER)) {
        missingNodeId = resolvedNodeId;
      }
    }

    // ダウンサンプリングによる補間ボケとそれによる差分誤検知を防ぐため。
    const logicalWidth = figmaRootNode?.absoluteBoundingBox?.width;
    const frameImage = await figmaService.getFrameImage(
      parsedDesignSource.fileKey,
      resolvedNodeId,
      targetWidth,
      logicalWidth,
      parsedDesignSource.version ?? figmaRootNode?.sourceVersion,
      {
        logicalBox: figmaRootNode?.absoluteBoundingBox,
        renderBox: figmaRootNode?.absoluteRenderBounds,
      },
      { ...exportOptions, node: figmaRootNode },
    );
    if (frameImage.effectMarginCrop) {
      console.error(
        `[compare_design] trimmed Figma effect margin to the logical bounding box (${frameImage.effectMarginCrop.width}x${frameImage.effectMarginCrop.height}px)`,
      );
    }

    return {
      designBase64: frameImage.base64,
      figmaExport: frameImage.figmaExport,
      figmaRootNode,
      resolvedNodeId,
      missingNodeId,
    };
  }

  // ローカルファイルのパス — 許可ディレクトリ内に存在するか検証する
  const safePath = await resolveSafePath(parsedDesignSource.filePath);
  const designBuffer = await fs.readFile(safePath);
  try {
    await sharp(designBuffer).metadata();
  } catch {
    throw new Error(
      `Failed to decode design image (file may be corrupt or truncated): ${safePath}`,
    );
  }
  const designBase64 = designBuffer.toString("base64");
  const figmaRootNode = await loadLocalFixtureNode(safePath);
  return {
    designBase64,
    figmaRootNode,
    resolvedNodeId: undefined,
    missingNodeId: undefined,
  };
}

interface ProjectRegions {
  cropRegion: CropRegion | undefined;
  cropUpdatedAt: string | undefined;
  // crop を保存したときのスクショ寸法。今回の撮影と食い違えば古い crop と判る。
  cropCapturedWidth: number | undefined;
  cropCapturedHeight: number | undefined;
  ignoreRegions: IgnoreRegion[];
  ignoreRegionEntries: IgnoreRegionConfigEntry[];
}

async function resolveProjectRegions(
  projectId: string | undefined,
  frameName: string | undefined,
  extraIgnoreRegions: IgnoreRegion[] | undefined,
): Promise<ProjectRegions> {
  let cropRegion: CropRegion | undefined;
  let cropUpdatedAt: string | undefined;
  let cropCapturedWidth: number | undefined;
  let cropCapturedHeight: number | undefined;
  let persistedIgnoreRegionEntries: IgnoreRegionConfigEntry[] = [];
  if (projectId) {
    const region = await getCropRegionForComparison(projectId, frameName);
    cropRegion = region?.region;
    cropUpdatedAt = region?.updatedAt;
    cropCapturedWidth = region?.capturedWidth;
    cropCapturedHeight = region?.capturedHeight;
    persistedIgnoreRegionEntries = await getIgnoreRegionConfigForComparison(projectId, frameName);
  }
  return {
    cropRegion,
    cropUpdatedAt,
    cropCapturedWidth,
    cropCapturedHeight,
    ignoreRegions: extraIgnoreRegions ?? [],
    ignoreRegionEntries: persistedIgnoreRegionEntries,
  };
}

// スクショの高さが design フレーム高を超えた分を自動で crop する。
// 「AIにフル任せ」の定義上、人間が project の cropRegion を手設定する
// 工程を無くすための自動化 (真の完成プランP1)。幅が一致しない場合は
// 撮影条件そのものが疑わしいため自動crop対象外とし、既存の preflight
// (width_mismatch等) に判断を委ねる。
const AUTO_CROP_WIDTH_TOLERANCE_PX = 2;
// preflight の幅許容 (DEFAULT_WIDTH_TOLERANCE_PX) と揃える。anchors を宣言した
// 比較では「同幅・異高」が前提なので、幅が実質一致するときだけ縦横比警告を降格する。
const ANCHOR_WIDTH_TOLERANCE_PX = 2;
// Figma のフレーム寸法は論理pt、スクショは撮影機の実ピクセル。実機やRetinaは
// 2x/3x で撮れるので、幅を素のまま比べると論理pt と実px を突き合わせてしまい、
// 高解像度の撮影が丸ごと自動crop の対象外になる。撮影倍率を先に割り出して
// 同じ空間へ揃える。倍率が下の候補に乗らん場合だけ「撮影条件が疑わしい」とみなす。
const AUTO_CROP_SUPPORTED_CAPTURE_SCALES = [1, 2, 3];

// 撮影幅がフレーム幅の何倍かを返す。候補のどれにも合わなければ undefined。
function resolveCaptureScale(screenshotWidth: number, frameWidth: number): number | undefined {
  if (frameWidth <= 0) {
    return undefined;
  }
  return AUTO_CROP_SUPPORTED_CAPTURE_SCALES.find(
    (scale) =>
      Math.abs(screenshotWidth - frameWidth * scale) <= AUTO_CROP_WIDTH_TOLERANCE_PX * scale,
  );
}
// 超過領域が「空白/背景色」とみなせる標準偏差の上限 (0-255 スケール)。
// これを超えるコンテンツ (文字・写真・追加セクション等) がある超過領域は
// 実装差分の可能性が高いため crop せず、通常どおり比較対象に含める。
const AUTO_CROP_UNIFORM_STDDEV_THRESHOLD = 8;

// 背景色を拾うときの縮小サイズ。最頻色を数えるだけなので原寸は要らん。
// 補間で元に無い色が生まれると最頻色がズレるため nearest で縮める。
const AUTO_CROP_BACKGROUND_SAMPLE_PX = 64;
// 背景色とみなす色差 (チャンネルごとの絶対差の上限)。
const AUTO_CROP_BACKGROUND_CHANNEL_TOLERANCE = 12;

type Rgb = readonly [number, number, number];

// 指定領域の最頻色を返す。ページ背景の代表値として使う。
async function resolveDominantColor(
  screenshotBuffer: Buffer,
  region: { left: number; top: number; width: number; height: number },
): Promise<Rgb | undefined> {
  const { data, info } = await sharp(screenshotBuffer)
    .extract(region)
    .resize(AUTO_CROP_BACKGROUND_SAMPLE_PX, AUTO_CROP_BACKGROUND_SAMPLE_PX, {
      fit: "fill",
      kernel: "nearest",
    })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const counts = new Map<string, number>();
  for (let offset = 0; offset < data.length; offset += info.channels) {
    const key = `${data[offset]},${data[offset + 1]},${data[offset + 2]}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let best: string | undefined;
  let bestCount = 0;
  for (const [key, count] of counts) {
    if (count > bestCount) {
      best = key;
      bestCount = count;
    }
  }
  if (!best) {
    return undefined;
  }
  const [r, g, b] = best.split(",").map(Number);
  return [r, g, b];
}

// 超過領域が「ページ背景がそのまま伸びとるだけ」かを判定する。
//
// 一様であることだけを条件にすると、単色で塗られた巨大なブロックまで余白と
// みなしてしまう。実際、360x600 の design に対し 360x1548 の実装という回帰の
// 検体では、超過948pxが単色 (ページ背景とは別の色) で埋まっており、
// 一様判定だけでは本物の差分ごと crop で消えてしまう。
// そこで「一様」に加えて「design 領域の背景色と同じ色」であることを要求する。
async function isExcessRegionBackgroundOnly(
  screenshotBuffer: Buffer,
  designRegion: { left: number; top: number; width: number; height: number },
  excessRegion: { left: number; top: number; width: number; height: number },
): Promise<boolean> {
  if (excessRegion.width <= 0 || excessRegion.height <= 0) {
    return true;
  }
  try {
    // stats() は入力画像そのものから算出され、積んだ extract は反映されん。
    // 一度バッファへ書き出してから測らんと、超過領域やのうて画像全体の
    // 標準偏差を見てしまう (実ページは design 側に必ず文字や画像があるので
    // 常に閾値超え = 自動crop が一度も発火せん)。
    const excess = await sharp(screenshotBuffer).extract(excessRegion).toBuffer();
    const stats = await sharp(excess).stats();
    const uniform = stats.channels.every(
      (channel) => channel.stdev <= AUTO_CROP_UNIFORM_STDDEV_THRESHOLD,
    );
    if (!uniform) {
      return false;
    }
    const background = await resolveDominantColor(screenshotBuffer, designRegion);
    if (!background) {
      return false;
    }
    const [er, eg, eb] = stats.channels.map((channel) => channel.mean);
    return (
      Math.abs(er - background[0]) <= AUTO_CROP_BACKGROUND_CHANNEL_TOLERANCE &&
      Math.abs(eg - background[1]) <= AUTO_CROP_BACKGROUND_CHANNEL_TOLERANCE &&
      Math.abs(eb - background[2]) <= AUTO_CROP_BACKGROUND_CHANNEL_TOLERANCE
    );
  } catch {
    // 抽出に失敗した場合は安全側 (crop しない) に倒す。
    return false;
  }
}

export async function resolveAutoCrop(
  existingCropRegion: CropRegion | undefined,
  figmaFrameBox: { width: number; height: number } | undefined,
  screenshotWidth: number | undefined,
  screenshotHeight: number | undefined,
  screenshotBuffer: Buffer,
): Promise<CropRegion | undefined> {
  if (existingCropRegion || !figmaFrameBox || !screenshotWidth || !screenshotHeight) {
    return undefined;
  }
  const captureScale = resolveCaptureScale(screenshotWidth, figmaFrameBox.width);
  if (captureScale === undefined) {
    return undefined;
  }
  // 以降はすべてスクショの実ピクセル空間で扱う。crop は design 画像にも同じ
  // 矩形で当たるが、design 側は撮影幅に合わせて書き出されるので空間は揃う。
  const frameWidthPx = figmaFrameBox.width * captureScale;
  const frameHeightPx = figmaFrameBox.height * captureScale;
  if (screenshotHeight <= frameHeightPx) {
    return undefined;
  }
  const excessRegion = {
    left: 0,
    top: Math.floor(frameHeightPx),
    width: Math.floor(screenshotWidth),
    height: Math.floor(screenshotHeight - frameHeightPx),
  };
  const designRegion = {
    left: 0,
    top: 0,
    width: Math.floor(Math.min(frameWidthPx, screenshotWidth)),
    height: Math.floor(frameHeightPx),
  };
  const backgroundOnly = await isExcessRegionBackgroundOnly(
    screenshotBuffer,
    designRegion,
    excessRegion,
  );
  if (!backgroundOnly) {
    return undefined;
  }
  // 撮影幅は Figma フレーム幅と最大 2px までズレても受け入れる。フレーム幅を
  // そのまま crop にすると、その分だけ画像をはみ出して範囲外と判定される。
  // 生成側で実寸法に収める。
  return {
    x: 0,
    y: 0,
    width: Math.min(frameWidthPx, screenshotWidth),
    height: Math.min(frameHeightPx, screenshotHeight),
  };
}

// comparison.normalization の screenshotWidth/Height は常に crop 適用前の
// native 実測値を報告する (cropApplied=true でも native のまま)。
// preflight の aspect_ratio_mismatch 判定に生の値を渡すと、design/screenshot
// 両方に同じ cropRegion を適用した後は必ず一致するはずの寸法が
// 「crop前 vs design」で比較されて誤検知する。cropRegion 適用時は
// 比較後の実サイズ (= cropRegion の寸法) を preflight に渡す。
function resolvePreflightDimensions(
  cropRegion: CropRegion | undefined,
  normalization:
    | {
        screenshotWidth?: number;
        screenshotHeight?: number;
        designNativeWidth?: number;
        designNativeHeight?: number;
      }
    | undefined,
  screenshotMeta: { width?: number; height?: number },
  figmaFrameBox: { width: number; height: number } | undefined,
): {
  screenshotWidth: number;
  screenshotHeight: number;
  rawScreenshotWidth: number;
  rawScreenshotHeight: number;
  figmaFrameWidth: number | undefined;
  figmaFrameHeight: number | undefined;
} {
  return {
    screenshotWidth:
      cropRegion?.width ?? normalization?.screenshotWidth ?? screenshotMeta.width ?? 0,
    screenshotHeight:
      cropRegion?.height ?? normalization?.screenshotHeight ?? screenshotMeta.height ?? 0,
    // crop 前の実寸法。crop が画像に収まっているかは crop 後の寸法とは比べられない。
    rawScreenshotWidth: normalization?.screenshotWidth ?? screenshotMeta.width ?? 0,
    rawScreenshotHeight: normalization?.screenshotHeight ?? screenshotMeta.height ?? 0,
    figmaFrameWidth: cropRegion?.width ?? normalization?.designNativeWidth ?? figmaFrameBox?.width,
    figmaFrameHeight:
      cropRegion?.height ?? normalization?.designNativeHeight ?? figmaFrameBox?.height,
  };
}

/**
 * スクロール撮影が画面全体を撮れとらん理由を返す。撮れとるなら undefined。
 *
 * 途中までの絵を完全な1枚として扱うと、下に残っとる差分を見んまま合格が出る。
 * 理由が付く場合は判定を人へ回し、その理由をそのまま次の手として返す。
 */
export function describeIncompleteScrollCapture(
  report: ScrollCaptureReport | undefined,
): string | undefined {
  if (report === undefined) return undefined;
  if (report.didNotScroll) {
    return "スクロール撮影を頼まれましたが、1回送っても画面が変わりませんでした。1画面ぶんしか撮れとらんので、この結果で合否は決められません。スクロールできる画面か、送る場所が正しいかを確かめてください。";
  }
  if (!report.startedAtTop) {
    return "スクロール撮影で上端まで戻し切れませんでした。繋いだ画像が画面の途中から始まっとる可能性があるので、この結果で合否は決められません。端末を手で上端まで戻してから、もう一度実行してください。";
  }
  if (report.truncatedAtCaptureLimit) {
    return `スクロール撮影が上限 ${report.captureCount} 枚で打ち切られ、画面の下端まで届いていません。繋いだ画像はコンテンツの途中までなので、この結果で合否は決められません。set_crop_region で節ごとに分けて比べてください。`;
  }
  return undefined;
}

export interface SystemIgnoreRegionsForComparison {
  regions: IgnoreRegion[];
  preCropRegions: IgnoreRegion[];
  verifiedTopInset: number | undefined;
}

function cropIncludesFullStatusBar(
  cropRegion: CropRegion | undefined,
  statusBarHeight: number,
): boolean {
  if (!cropRegion) return true;
  const appliedTop = Math.max(0, Math.floor(cropRegion.y));
  const appliedBottom = Math.floor(cropRegion.y + cropRegion.height);
  return appliedTop === 0 && appliedBottom >= statusBarHeight;
}

export function buildSystemIgnoreRegionsForComparison(
  args: CompareDesignRunArgs,
  screenshotMeta: Metadata,
  cropRegion: CropRegion | undefined,
  scrollCapture: ScrollCaptureReport | undefined,
): SystemIgnoreRegionsForComparison {
  const maskSystemUi = args.mask_system_ui ?? args.capture_device !== undefined;
  if (!maskSystemUi) {
    return { regions: [], preCropRegions: [], verifiedTopInset: undefined };
  }

  // 繋いだ後の画像は必ず縦長になる。その寸法から向きを推すと、横向きで撮った
  // 画面が縦向き扱いになり、OSの帯の位置と厚みを取り違えて本文を隠してしまう。
  // 帯の判定には、繋ぐ前の1画面の寸法を使う。
  const viewportWidth = scrollCapture?.viewportWidth ?? screenshotMeta.width ?? 0;
  const viewportHeight = scrollCapture?.viewportHeight ?? screenshotMeta.height ?? 0;
  const outputHeight = screenshotMeta.height ?? scrollCapture?.stitchedHeight ?? 0;
  const fullRegions = buildSystemBarIgnoreRegions(
    viewportWidth,
    viewportHeight,
    args.capture_device ?? "android",
    undefined,
    outputHeight,
  );
  const regions = cropRegion
    ? buildSystemBarIgnoreRegions(
        viewportWidth,
        viewportHeight,
        args.capture_device ?? "android",
        cropRegion,
        outputHeight,
      )
    : fullRegions;
  const fullStatusBarRegion = fullRegions.find((region) => region.label === "system:status-bar");
  const verifiedTopInset =
    args.capture_device === undefined
      ? undefined
      : getVerifiedSystemBarTopInset(viewportWidth, viewportHeight, args.capture_device);
  return {
    regions,
    preCropRegions: fullRegions,
    // post-crop の短い mask を端末 inset と誤認すると、同じ量のレイアウト回帰を
    // 許容してしまう。crop 前の全高を保持し、その帯を丸ごと含む場合だけ使う。
    verifiedTopInset:
      fullStatusBarRegion &&
      verifiedTopInset !== undefined &&
      fullStatusBarRegion.height === verifiedTopInset &&
      cropIncludesFullStatusBar(cropRegion, fullStatusBarRegion.height)
        ? verifiedTopInset
        : undefined,
  };
}

interface FigmaProvenance {
  figmaFileKey: string;
  figmaNodeId: string | undefined;
  figmaPageName: string | undefined;
}

function applyFigmaProvenance(
  comparison: Awaited<ReturnType<typeof compareImages>>,
  provenance: FigmaProvenance | undefined,
): void {
  if (!comparison.diffReport || !provenance) return;
  comparison.diffReport.issues = comparison.diffReport.issues.map((issue) => ({
    ...issue,
    evidence: {
      ...issue.evidence,
      figmaFileKey: issue.evidence.figmaFileKey ?? provenance.figmaFileKey,
      figmaNodeId: issue.evidence.figmaNodeId ?? provenance.figmaNodeId,
      figmaPageName: issue.evidence.figmaPageName ?? provenance.figmaPageName,
    },
  }));
}

// 自走ループの停止判定。履歴記録に失敗しても比較結果自体は返す。
async function evaluateLoopGuardSafely(
  input: Parameters<typeof recordIterationAndEvaluate>[0],
): Promise<LoopGuardReport | undefined> {
  try {
    return await recordIterationAndEvaluate(input);
  } catch (e: unknown) {
    console.warn("[compare_design] loop-guard failed:", e instanceof Error ? e.message : e);
    return undefined;
  }
}

/**
 * 撮影条件が同じかどうかの見方は、撮り方で変わる。
 *
 * URLを開いてページ全体を撮る場合、高さは中身の量で決まる。実装で1行足しただけ
 * でも変わるので、高さを条件に入れると「実装を直したから比べられない」という
 * 逆立ちが起きる。この場合は幅だけで見る。
 *
 * 画像を渡す場合や端末から撮る場合は、高さも撮る側が決めた値。違う高さを同じ
 * 条件として扱うと、別の大きさの絵で出した数値を並べて比べることになる。
 */
function isSameCaptureCondition(
  entry: RecentComparison,
  captureWidth: number,
  captureHeight: number | undefined,
  heightIsContentDriven: boolean,
): boolean {
  if (entry.captureWidth !== captureWidth) {
    return false;
  }
  if (heightIsContentDriven || (entry.normalization?.screenshotBottomPaddingRows ?? 0) > 0) {
    return true;
  }
  return entry.captureHeight === captureHeight;
}

function buildCaptureAwareCritique(
  report: DiffReport | undefined,
  priorComparisons: RecentComparison[],
  captureWidth: number | undefined,
  captureHeight: number | undefined,
  heightIsContentDriven: boolean,
): CritiqueNote | undefined {
  if (!report || priorComparisons.length === 0 || typeof captureWidth !== "number") {
    return undefined;
  }

  // 今回と同じ撮影条件が続いている直近の回だけを比べる。新しい方から遡り、
  // 条件が違う回に当たったらそこで止める。直近の固定高が違うのに、それより古い
  // 足し行の回だけを拾って比べることはしない。履歴 (getRecentComparisons) は
  // ループガードと違ってリセットされないので、全件が揃うことは求めない。
  const comparableReports: DiffReport[] = [];
  for (let index = priorComparisons.length - 1; index >= 0; index--) {
    const entry = priorComparisons[index];
    if (!isSameCaptureCondition(entry, captureWidth, captureHeight, heightIsContentDriven)) {
      break;
    }
    comparableReports.unshift(entry.report);
  }
  if (comparableReports.length > 0) {
    return selfCritique(report, comparableReports);
  }

  for (let index = priorComparisons.length - 1; index >= 0; index--) {
    const prior = priorComparisons[index];
    if (typeof prior.captureWidth !== "number") continue;
    const changed =
      prior.captureWidth !== captureWidth
        ? `撮影幅 ${prior.captureWidth}px → ${captureWidth}px`
        : `撮影高さ ${prior.captureHeight ?? "不明"}px → ${captureHeight ?? "不明"}px`;
    return {
      concern: "capture-changed",
      advice: `撮影条件（${changed}）が変わったため、前回との悪化判定は行っていません。`,
    };
  }

  return undefined;
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: 既存コードの複雑度であり本PRの変更対象外。別途リファクタで対応予定。
export async function runCompareDesign(
  args: CompareDesignRunArgs,
  options: { onAlignmentMatchRate?: (matchRate: number) => void } = {},
): Promise<CompareDesignRunOutput> {
  const parsedDesignSource = parseDesignInput(args.design_source);
  const effectiveThreshold = resolveThreshold(args.threshold, args.profile);

  // screenshot_url 撮影前に last-used ノードを解決し、フレームの実幅を capture_width に使えるようにする。
  const { fallbackNodeId, lastUsedNodeNote } =
    parsedDesignSource.type === "figma_url" && !parsedDesignSource.nodeId
      ? await resolveLastUsedFallback(args, parsedDesignSource.fileKey)
      : { fallbackNodeId: undefined, lastUsedNodeNote: undefined };

  // スクリーンショットの読み込み — 許可されたディレクトリ内にあることを検証する
  const resolvedScreenshot = await resolveScreenshotPath(args, fallbackNodeId);
  const screenshotPath = resolvedScreenshot.screenshotPath;
  const dynamicIgnoreRegions = await detectDynamicIgnoreRegions(
    screenshotPath,
    resolvedScreenshot.dynamicSamplePaths,
  );
  const screenshotBuffer = await fs.readFile(screenshotPath);
  const screenshotBase64 = screenshotBuffer.toString("base64");
  let screenshotMeta: Metadata;
  try {
    screenshotMeta = await sharp(screenshotBuffer, {
      limitInputPixels: MAX_DECODE_PIXELS,
    }).metadata();
  } catch {
    throw new Error(
      `Failed to decode screenshot image (file may be corrupt or truncated): ${screenshotPath}`,
    );
  }
  // 巨大な縦長スクショは raw デコードでプロセスを OOM させる。
  // 比較前に天井を超える入力を明確なエラーで弾く。
  const screenshotPixelCount = (screenshotMeta.width ?? 0) * (screenshotMeta.height ?? 0);
  if (screenshotPixelCount > MAX_DECODE_PIXELS) {
    throw new Error(
      `Screenshot too large to compare safely: ${screenshotMeta.width}x${screenshotMeta.height} ` +
        `(${screenshotPixelCount} px exceeds the ${MAX_DECODE_PIXELS} px ceiling). ` +
        `Crop or downscale the screenshot before comparing.`,
    );
  }
  const targetWidth = screenshotMeta.width;

  const { designBase64, figmaExport, figmaRootNode, resolvedNodeId, missingNodeId } =
    await resolveDesignAssets(
      parsedDesignSource,
      args.frame_name,
      targetWidth,
      screenshotMeta.height,
      fallbackNodeId,
      // 既定は false (ノード自身の背景塗りを含めて書き出す)。contents_only: true
      // はフレームの背景を落とすため、白を敷いた偽の下地と実装側の実際の背景
      // (グラデーション等) が比べられて偽FAILになる。内容だけを比較したい
      // 場合は figma_contents_only: true を明示的に指定する。
      {
        contentsOnly: args.figma_contents_only ?? false,
        useAbsoluteBounds: args.figma_use_absolute_bounds,
      },
    );

  const {
    cropRegion: manualCropRegion,
    cropUpdatedAt,
    cropCapturedWidth,
    cropCapturedHeight,
    ignoreRegions: projectIgnoreRegions,
    ignoreRegionEntries: projectIgnoreRegionEntries,
  } = await resolveProjectRegions(
    args.project_id,
    args.frame_name ?? figmaRootNode?.name,
    args.ignore_regions,
  );
  const autoCropRegion = await resolveAutoCrop(
    manualCropRegion,
    figmaRootNode?.absoluteBoundingBox ?? undefined,
    screenshotMeta.width,
    screenshotMeta.height,
    screenshotBuffer,
  );
  const cropRegion = manualCropRegion ?? autoCropRegion;
  const systemIgnoreRegions = buildSystemIgnoreRegionsForComparison(
    args,
    screenshotMeta,
    cropRegion,
    resolvedScreenshot.scrollCapture,
  );
  const ignoreRegions = [
    ...projectIgnoreRegions,
    ...systemIgnoreRegions.regions,
    ...shiftRegionsIntoCropSpace(dynamicIgnoreRegions, cropRegion),
  ];
  const fallbackIgnoreRegions = [...dynamicIgnoreRegions, ...systemIgnoreRegions.preCropRegions];

  const screenshotIsSingleViewport =
    (args.capture_device !== undefined && args.capture_scroll !== true) ||
    args.screenshot_single_viewport === true;
  const comparison = await compareImages(
    {
      designBase64,
      screenshotBase64,
      threshold: effectiveThreshold,
      onAlignmentMatchRate: options.onAlignmentMatchRate,
      cropRegion,
      figmaNodeId: resolvedNodeId,
      ignoreRegions,
      ignoreRegionEntries: projectIgnoreRegionEntries,
      ignoreRegionFileKey:
        parsedDesignSource.type === "figma_url" ? parsedDesignSource.fileKey : undefined,
      ignoreRegionNodeId: resolvedNodeId,
      fallbackIgnoreRegions,
      verifiedSystemUiTopInset: systemIgnoreRegions.verifiedTopInset,
      designBackground: args.design_background,
      // contents_only: true の書き出しはノード自身の背景塗りを落とすため、その
      // 完全透明画素だけ「デザインが色を指定していない」として採点から外す。
      // ローカル PNG の透明は意図的な穴のこともあるため外さない。
      treatTransparentDesignAsUnspecified: figmaExport?.conditions.contentsOnly === true,
      // 1画面だけ撮った入力では画面外の行が写り得ないので、design より短い分を
      // 「実装に無い」とは見なさず下端を足さない。capture_device (scroll 無し) は
      // 常に1画面撮影。ローカル PNG は撮影範囲の情報が無いため、呼び出し側が
      // 1画面撮影と分かるときだけ screenshot_single_viewport で明示する。
      screenshotIsSingleViewport,
      anchors: args.anchors,
      localAlignmentTolerancePx: args.local_alignment_tolerance_px,
      rasterizationTolerance: args.rasterization_tolerance,
    },
    figmaRootNode,
    `cmp-${randomUUID()}`,
  );
  const effectiveIgnoreRegions =
    comparison.ignoreRegionResolution?.effectiveRegions ?? ignoreRegions;
  // 座標条件を照合した保存済みマスクも含めてから候補を出し、同じ帯を二重提案しない。
  const toastBandCandidates = await detectToastBandCandidates(
    screenshotPath,
    args.capture_device !== undefined,
    effectiveIgnoreRegions,
  );
  const figmaProvenance =
    parsedDesignSource.type === "figma_url"
      ? {
          figmaFileKey: parsedDesignSource.fileKey,
          figmaNodeId: resolvedNodeId,
          figmaPageName: figmaRootNode?.name,
        }
      : undefined;
  applyFigmaProvenance(comparison, figmaProvenance);
  const comparisonConditions = comparison.normalization
    ? describeComparisonConditions(
        {
          design: {
            width: comparison.normalization.designNativeWidth,
            height: comparison.normalization.designNativeHeight,
          },
          screenshot: { width: screenshotMeta.width ?? 0, height: screenshotMeta.height ?? 0 },
        },
        args.comparison_conditions,
        {
          design: figmaExport
            ? {
                requested: {
                  source: "figma-export-request",
                  pixelRatio: figmaExport.conditions.scale,
                  contentsOnly: figmaExport.conditions.contentsOnly,
                  useAbsoluteBounds: figmaExport.conditions.useAbsoluteBounds,
                },
              }
            : undefined,
          screenshot: resolvedScreenshot.scrollCapture
            ? {
                observed: {
                  source: "scroll-capture",
                  viewportPixels: {
                    width: resolvedScreenshot.scrollCapture.viewportWidth,
                    height: resolvedScreenshot.scrollCapture.viewportHeight,
                  },
                },
              }
            : undefined,
        },
      )
    : undefined;
  const appliedCropRegion = comparison.normalization?.cropRegion;

  // 確信度レイヤー: 設定ミスを検知・説明し、結果ヘッドラインを構造/色に分離する。
  const figmaFrameBox = figmaRootNode?.absoluteBoundingBox ?? undefined;
  const regionScores = comparison.diffReport?.regionScores ?? [];
  const preflightDimensions = resolvePreflightDimensions(
    appliedCropRegion,
    comparison.normalization,
    screenshotMeta,
    figmaFrameBox,
  );
  const preflight = runPreflight({
    screenshotWidth: preflightDimensions.screenshotWidth,
    screenshotHeight: preflightDimensions.screenshotHeight,
    rawScreenshotWidth: preflightDimensions.rawScreenshotWidth,
    rawScreenshotHeight: preflightDimensions.rawScreenshotHeight,
    figmaFrameWidth: preflightDimensions.figmaFrameWidth,
    figmaFrameHeight: preflightDimensions.figmaFrameHeight,
    figmaLogicalFrameWidth: figmaFrameBox?.width,
    screenshotSource: args.capture_device
      ? "capture_device"
      : args.screenshot_url
        ? "screenshot_url"
        : "screenshot",
    cropRegion,
    cropUpdatedAt,
    // 自動 crop は今回の画像から求めた矩形なので、古さの判定対象にせん。
    // 保存済みの手動 crop のときだけ、保存時の撮影寸法を渡す。
    cropCapturedWidth: manualCropRegion ? cropCapturedWidth : undefined,
    cropCapturedHeight: manualCropRegion ? cropCapturedHeight : undefined,
    figmaChildCount: figmaRootNode?.children?.length,
    figmaNodeType: figmaRootNode?.type,
  });

  preflight.warnings.push(...(figmaExport?.warnings ?? []));
  if (comparisonConditions?.status === "mismatch") {
    preflight.warnings.push({
      code: "comparison_conditions_mismatch",
      severity: "critical",
      message: comparisonConditions.message,
      suggestedFix: comparisonConditions.message,
    });
  }

  // 同幅・異高は anchors を宣言した比較では前提条件であり、設定ミスではない。
  // 既定では縦横比不一致を critical で拾って likely_misconfig に倒すため、
  // 幅が一致する場合に限りその警告を降格してアンカー検査へ判定を委ねる。
  // 幅まで違う入力は撮影条件そのものが不整合なので、そちらの判断を優先して降格しない。
  const anchorsDeclared = args.anchors !== undefined && args.anchors.length > 0;
  const widthsMatchForAnchors =
    typeof preflightDimensions.figmaFrameWidth === "number" &&
    Number.isFinite(preflightDimensions.figmaFrameWidth) &&
    Math.abs(preflightDimensions.figmaFrameWidth - preflightDimensions.screenshotWidth) <=
      ANCHOR_WIDTH_TOLERANCE_PX;
  // 比較側が縮めずに上端揃えで比べた回は、高さの差そのものが差分画像に出ている。
  // 縦横比不一致を critical のまま残すと、比較が成立しているのに設定ミスと
  // 判定され、実装の高さ差を直す前にループが止まる。
  const screenshotBottomPaddingRows = comparison.normalization?.screenshotBottomPaddingRows ?? 0;
  const preflightWarnings = preflight.warnings.map((warning) => {
    if (warning.code !== "aspect_ratio_mismatch" || warning.severity !== "critical") {
      return warning;
    }
    // 足した行がある回は anchors 宣言より先に知らせる。anchors が通っても足した行は
    // 「スクリーンショットに無い行」として差分に入るので、anchors だけを見に行くと
    // 直すべき不足を見逃す。
    if (screenshotBottomPaddingRows > 0) {
      const anchorNote =
        anchorsDeclared && widthsMatchForAnchors
          ? "高さ方向の位置整合はアンカー検査でも評価します。"
          : "";
      return {
        ...warning,
        severity: "warning" as const,
        message: `${warning.message} ただし幅は一致しているため、縮小せず上端揃えで比較しました。高さの差 ${screenshotBottomPaddingRows}px はスクリーンショットに無い行として差分に数えています（実装側の内容差として確認してください）。${anchorNote}`,
      };
    }
    if (anchorsDeclared && widthsMatchForAnchors) {
      return {
        ...warning,
        severity: "warning" as const,
        message: `${warning.message} ただし anchors が宣言されているため、高さ方向の位置整合はアンカー検査で評価します。`,
      };
    }
    return warning;
  });

  // 診断は元の preflight 警告で行い、その後に表示用の拡張を加える。
  // 採点行の bbox は比較キャンバス座標なので、面積の重みも同じキャンバスで取る。
  // ユーザー指定の ignore 以外に採点から外した画素 (letterbox の余白、
  // contents_only 未指定画素) も「カバーされていない一致面」と見なすと、
  // 採点面が小さい比較で構造一致率が水増しされる。SSIM が実際に外した
  // 画素数をそのまま渡す。採点結果が無い回は従来のユーザー指定分だけ。
  const excludedFromScoring =
    comparison.diffReport?.structuralAssessment?.excludedPixelCount ??
    comparison.ignoreRegionResolution?.maskedPixelCount;
  const comparisonHeadline =
    comparison.comparisonHeadline ??
    buildComparisonHeadline(
      regionScores,
      comparison.matchRate,
      comparison.ignoreRegionResolution?.effectiveCanvas !== undefined ||
        excludedFromScoring !== undefined
        ? {
            ...(comparison.ignoreRegionResolution?.effectiveCanvas ?? {
              width: comparison.normalization?.designNativeWidth ?? 0,
              height: comparison.normalization?.designNativeHeight ?? 0,
            }),
            maskedPixelCount: excludedFromScoring ?? 0,
            ...(comparison.diffReport?.unscoredDiffArea !== undefined
              ? { unscoredDiffArea: comparison.diffReport.unscoredDiffArea }
              : {}),
          }
        : undefined,
    );
  const diagnosis = diagnoseComparison({
    matchRate: comparison.matchRate,
    // 比較対象そのものの行は子と範囲が重なる。平均に入れると同じ画素を二重に
    // 数えて、しきい値をまたぐかどうかが変わる。
    regionScores: selectScoringRegions(regionScores),
    preflightWarnings,
    normalization: comparison.normalization,
  });

  // blank_frame 警告をフレーム候補付きに強化し、前回使用ノード info を先頭に追加する。
  const screenWidth = comparison.normalization?.screenshotWidth ?? screenshotMeta.width;
  const screenHeight = comparison.normalization?.screenshotHeight ?? screenshotMeta.height;
  let finalPreflightWarnings =
    parsedDesignSource.type === "figma_url"
      ? await enhanceBlankFrameWarning(
          preflightWarnings,
          parsedDesignSource.fileKey,
          screenWidth,
          screenHeight,
        )
      : preflightWarnings;

  if (lastUsedNodeNote) {
    const infoWarning: PreflightWarning = {
      code: "last_used_node",
      severity: "info",
      message: lastUsedNodeNote,
    };
    finalPreflightWarnings = [infoWarning, ...finalPreflightWarnings];
  }

  // ノードが今の Figma に無いのに比較が通るのは、過去に取った画像が
  // キャッシュに残っとるため。黙って通すと、消えた設計へ向かって
  // 実装を直し続けることになる。先頭に出して合否も止める。
  if (missingNodeId) {
    const missingWarning: PreflightWarning = {
      code: "design_node_missing",
      severity: "critical",
      message: `指定したノード ${missingNodeId} は現在の Figma に見つかりません。過去に取得した画像と比較しています。`,
      suggestedFix:
        "list_figma_frames で現在のノードを確認し、作り直されたフレームの id へ差し替えてください。",
    };
    finalPreflightWarnings = [missingWarning, ...finalPreflightWarnings];
  }

  const finalPreflight = { warnings: finalPreflightWarnings };

  // 分割できなかった回は領域が空になるが、差分が無いわけではない。
  // 0 のまま流すと「残課題ゼロ」と読める行が出るので、1件として数える。
  const regionCount = comparison.clusterCollapse ? 1 : comparison.diffRegions.length;
  const targetNodeIds = buildTargetNodeIds(comparison.diffReport, comparison.diffRegions);
  const structuralReviewResult = resolveStructuralVerdict(
    comparison.diffReport,
    comparison.diffPixelCount,
  );
  // 空白書き出しの自動フォールバックで要求と実際の書き出し条件がずれることが
  // ある。履歴キーには実際に使った条件を記録し、条件違いの比較を混ぜない (#125)。
  const baseSourceKey = buildComparisonSourceKey(
    parsedDesignSource,
    resolvedNodeId,
    args.design_background,
    figmaExport
      ? {
          contentsOnly: figmaExport.conditions.contentsOnly,
          useAbsoluteBounds: figmaExport.conditions.useAbsoluteBounds,
        }
      : {
          // 書き出しを実行していない経路でも、要求側の既定 (contentsOnly: false)
          // を履歴キーに反映させないと、同じ条件の比較が無印キーと接尾辞付き
          // キーに分かれて履歴が混ざる。
          contentsOnly: args.figma_contents_only ?? false,
          useAbsoluteBounds: args.figma_use_absolute_bounds,
        },
  );
  // 中身の高さは修正のたびに変わる。座標条件だけを鍵にし、未指定の既存履歴は維持する。
  const coordinateIdentity = comparisonConditions
    ? {
        design: {
          declared: declaredCoordinates(comparisonConditions.design.declared),
          // 書き出し条件(contentsOnly/useAbsoluteBounds)は履歴キーの export 接尾辞が
          // 既に担っている。座標ハッシュに混ぜると既存履歴と恒久的に分かれるため除外する。
          requested: comparisonConditions.design.requested && {
            source: comparisonConditions.design.requested.source,
            pixelRatio: comparisonConditions.design.requested.pixelRatio,
          },
        },
        screenshot: {
          declared: declaredCoordinates(comparisonConditions.screenshot.declared),
          observed: comparisonConditions.screenshot.observed,
        },
      }
    : undefined;
  const hasCoordinateIdentity =
    coordinateIdentity !== undefined &&
    (coordinateIdentity.design.declared !== undefined ||
      coordinateIdentity.screenshot.declared !== undefined ||
      coordinateIdentity.screenshot.observed !== undefined);
  const coordinateSuffix = hasCoordinateIdentity
    ? `|conditions:${createHash("sha256").update(JSON.stringify(coordinateIdentity)).digest("hex")}`
    : "";
  const sourceKey = scopeComparisonCampaign(
    `${baseSourceKey}${coordinateSuffix}`,
    args.campaign_id,
  );
  const priorComparisons = getRecentComparisons(sourceKey);
  const captureWidth = comparison.normalization?.screenshotWidth;
  const captureHeight = comparison.normalization?.screenshotHeight;
  // URLを開いて撮る場合だけ、高さは中身の量で決まる。
  // 繋いだ縦長画像の高さは、実装の中身の量と重なりの測り方で毎回わずかに変わる。
  // 撮影条件が変わったと見なすと、履歴が毎回リセットされて足踏みを検出できん。
  // 上端揃えで足りない行を足した回も、撮影高さが実装の中身の量で変わる。
  // この回自身の撮影条件だけを記録する。前回の足し行を今回へ引き継ぐと、
  // 修復後の固定高を別の高さへ変えた回まで同条件として許してしまう。
  // 足し行の履歴との照合は、それぞれの回の条件を使って判定する。
  const heightIsContentDriven =
    typeof args.screenshot_url === "string" ||
    resolvedScreenshot.scrollCapture !== undefined ||
    (comparison.normalization?.screenshotBottomPaddingRows ?? 0) > 0;
  const critique = buildCaptureAwareCritique(
    comparison.diffReport,
    priorComparisons,
    captureWidth,
    captureHeight,
    heightIsContentDriven,
  );
  const perceptibleDiffRatio = comparison.diffReport?.perceptibleDiffRatio;
  const pixelsContradictPass = isPassContradictedByPixels(
    structuralReviewResult.verdict,
    perceptibleDiffRatio,
  );

  // 色と文字は値そのもので比べる。撮影と Figma ノードの両方が揃ったときだけ動く。
  const tokenDiff = runTokenDiffSafely(
    figmaRootNode,
    resolvedScreenshot.domStyles,
    screenshotMeta.width,
  );
  const tokenDiffBlocking = tokenDiff ? blockingMismatches(tokenDiff) : [];
  // 合否を落とす食い違いがあるときだけ、その説明を前面に出す。
  const tokenDiffSummary =
    tokenDiff && tokenDiffBlocking.length > 0
      ? buildTokenDiffSummary(tokenDiff, tokenDiffBlocking)
      : undefined;

  // 設計がフルページ、撮影がそれより短い時は、画素差から実装の良し悪しを
  // 決められん。crop 済みなら比較範囲は揃っとるので対象外。
  const aspectMismatchInconclusive = isFullPageAgainstShorterCapture(comparison.normalization);

  // スクロール撮影が画面全体を撮り切れとらんとき、その画像は「途中まで」でしかない。
  // 途中までの絵がたまたま設計と合っても、その下がどうなっとるかは見とらん。
  // 合格を出すとループがそこで止まるので、人が見る状態にする。
  const scrollCaptureIncomplete = describeIncompleteScrollCapture(resolvedScreenshot.scrollCapture);

  // 宣言アンカーの位置規則を検査した結果。anchors 未指定の比較では undefined。
  const anchorCheck = comparison.anchorCheck;
  const anchorCheckFailed = anchorCheck?.verdict === "fail";
  const anchorFailureSummary =
    anchorCheck !== undefined && anchorCheckFailed
      ? buildAnchorFailureSummary(anchorCheck)
      : undefined;

  const status = buildStatus(
    structuralReviewResult.verdict,
    diagnosis.likelyMisconfig,
    perceptibleDiffRatio,
    tokenDiffBlocking.length,
    comparisonConditions?.status === "mismatch" ||
      aspectMismatchInconclusive ||
      missingNodeId !== undefined ||
      scrollCaptureIncomplete !== undefined,
    anchorCheckFailed,
    anchorCheck !== undefined && !anchorCheck.evaluated,
  );
  // 経路を必ず出す。無言で画素経路へ落ちていることに呼び出し側が気づけないと、
  // 「色は見てもらえている」と誤解したまま作業が進む。
  // アンカー違反で FAIL になったとき、経路を pixel と書くと
  // 「画素で負けた」と読まれてしまう。宣言規則が根拠だったと分かるよう独立させる。
  const verdictRoute: VerdictRoute = anchorCheckFailed
    ? "anchor"
    : tokenDiffBlocking.length > 0
      ? "token-diff"
      : "pixel";

  // 呼び出し側は nextAction に従うよう案内しているので、status が人間レビューを
  // 指しているのに nextAction が「完了を確認せよ」と言う状態を作らない。
  const diagnosisNextAction =
    comparisonConditions?.status === "mismatch"
      ? comparisonConditions.message
      : diagnosis.likelyMisconfig
        ? buildMisconfigNextAction(diagnosis)
        : pixelsContradictPass
          ? buildPixelContradictionNextAction(perceptibleDiffRatio)
          : anchorFailureSummary !== undefined
            ? `${anchorFailureSummary} 宣言した位置規則 (top-ratio / bottom-fixed) を実装側が満たしていません。配置を修正して再度 compare_design で検証してください。`
            : tokenDiffSummary !== undefined
              ? `${tokenDiffSummary} 値が分かっているので、該当箇所の指定を設計側の値へ直してください。`
              : scrollCaptureIncomplete !== undefined
                ? scrollCaptureIncomplete
                : (buildDiagnosisNextAction(diagnosis) ??
                  buildNextAction(
                    structuralReviewResult.verdict,
                    regionCount,
                    targetNodeIds,
                    comparison.clusterCollapse,
                  ));
  const loopGuard = await evaluateLoopGuardSafely({
    sourceKey,
    comparisonId: comparison.comparisonId,
    matchRate: comparison.matchRate,
    captureWidth,
    captureHeight,
    heightIsContentDriven,
    diffPixelCount: comparison.diffPixelCount,
    regionCount,
    perceptibleDiffRatio,
    structuralVerdict: structuralReviewResult.verdict,
    status,
  });
  const persistDiffImageNeeded = shouldPersistDiffImage(
    status,
    structuralReviewResult.verdict,
    comparison.matchRate,
    comparison.diffPixelCount,
  );
  const resultNormalization = comparison.normalization
    ? {
        ...comparison.normalization,
        autoCropped: autoCropRegion !== undefined && comparison.normalization.cropApplied,
        cropRegion: appliedCropRegion,
        cropSource: comparison.normalization.cropApplied
          ? manualCropRegion
            ? ("explicit-project" as const)
            : autoCropRegion
              ? ("auto" as const)
              : ("none" as const)
          : ("none" as const),
      }
    : undefined;
  const maskResolution = comparison.ignoreRegionResolution;
  const verificationContext =
    resultNormalization &&
    maskResolution?.effectiveCanvas &&
    maskResolution.effectiveRegions &&
    maskResolution.maskedPixelCount !== undefined &&
    maskResolution.maskSha256
      ? buildVerificationContext({
          version: 1,
          design: {
            sourceIdentitySha256: createHash("sha256").update(baseSourceKey).digest("hex"),
            imageSha256: createHash("sha256")
              .update(Buffer.from(designBase64, "base64"))
              .digest("hex"),
            background: normalizeDesignBackground(args.design_background),
            // 省略時は完全透明画素を採点から外す契約になるため、verify_fix の
            // 再現で明示/省略を区別できるよう記録する。
            backgroundExplicit: args.design_background !== undefined,
            figmaExportConditions: figmaExport?.conditions ?? null,
          },
          comparison: {
            effectiveThreshold,
            profile: args.profile ?? null,
            screenshotSingleViewport: screenshotIsSingleViewport || undefined,
            declaredConditions: ComparisonConditionsInputSchema.parse(
              args.comparison_conditions ?? {},
            ),
            geometry: {
              designNativeWidth: resultNormalization.designNativeWidth,
              designNativeHeight: resultNormalization.designNativeHeight,
              screenshotWidth: resultNormalization.screenshotWidth,
              cropApplied: resultNormalization.cropApplied,
              autoCropped: resultNormalization.autoCropped,
              cropRegion: resultNormalization.cropRegion,
              workingCropRegion: resultNormalization.workingCropRegion,
              cropSource: resultNormalization.cropSource,
              // 足りない行を足して上端揃えで比べた回だけ記録する。高さや contain 倍率の変化は
              // 実装の修正で起きる比較結果なので、既存の契約どおり文脈には入れない。
              ...(resultNormalization.screenshotBottomPaddingRows === undefined
                ? {}
                : { alignment: "top-aligned" as const }),
              // contain 正規化で比べた回だけ記録する。足し行無しで直接 1:1 の回は
              // 鍵を持たず、verify_fix はこれで「高さが揃った」と「contain に戻った」を
              // 区別する。倍率は比較結果なので文脈に入れない。
              ...(resultNormalization.containResized === true
                ? { containResized: true as const }
                : {}),
            },
          },
          mask:
            maskResolution.maskedPixelCount === 0 || maskResolution.effectiveRegions.length === 0
              ? { status: "none" }
              : {
                  status: "applied",
                  coordinateContext: {
                    canvas_width: maskResolution.coordinateContext.canvas_width,
                    canvas_height: maskResolution.coordinateContext.canvas_height,
                    design_original_width: maskResolution.coordinateContext.design_original_width,
                    design_original_height: maskResolution.coordinateContext.design_original_height,
                    screenshot_original_width:
                      maskResolution.coordinateContext.screenshot_original_width,
                    screenshot_original_height:
                      maskResolution.coordinateContext.screenshot_original_height,
                    crop_region: maskResolution.coordinateContext.crop_region,
                  },
                  effectiveCanvas: maskResolution.effectiveCanvas,
                  effectiveRegions: maskResolution.effectiveRegions,
                  maskedPixelCount: maskResolution.maskedPixelCount,
                  maskSha256: maskResolution.maskSha256,
                  appliedIds: maskResolution.appliedIds,
                  legacyIds: maskResolution.legacyIds,
                },
        })
      : undefined;
  const result = CompareDesignResultSchema.parse({
    status,
    ...comparison,
    comparisonConditions,
    scrollCapture: resolvedScreenshot.scrollCapture,
    normalization: resultNormalization,
    verificationContext,
    diffImagePath:
      comparison.diffImageBase64 && persistDiffImageNeeded
        ? await persistDiffImage(
            await redactImageBase64ForPublicExport(
              comparison.diffImageBase64,
              effectiveIgnoreRegions,
            ),
            comparison.comparisonId,
          )
        : undefined,
    remainingIssues: regionCount,
    completionCriteria: buildCompletionCriteria(
      comparison.matchRate,
      comparison.diffPixelCount,
      regionCount,
      structuralReviewResult.verdict,
      structuralReviewResult.rationale,
      perceptibleDiffRatio,
      tokenDiff,
      anchorCheck,
      comparison.diffReport?.structuralAssessment,
      comparisonConditions,
    ),
    tokenDiff,
    verdictRoute,
    nextAction:
      comparisonConditions?.status === "unverified"
        ? `${comparisonConditions.message} ${diagnosisNextAction}`
        : diagnosisNextAction,
    suggestion: diagnosis.likelyMisconfig
      ? diagnosis.headline
      : pixelsContradictPass
        ? buildPixelContradictionSuggestion(perceptibleDiffRatio)
        : (anchorFailureSummary ??
          tokenDiffSummary ??
          buildSuggestion(structuralReviewResult.verdict, comparison.matchRate, regionCount)),
    critique,
    preflight: finalPreflight,
    figmaExport,
    comparisonHeadline,
    diagnosis,
    loopGuard,
    toastBandCandidates: toastBandCandidates.length > 0 ? toastBandCandidates : undefined,
  });

  // 閾値未満の低振幅差分だけがあると diffPixelCount=0 / PASS に見える。
  // ぼかし半径の照合用途では誤判定になるため、件数と併せて警告を添える (designdiff#218)。
  if (result.diffPixelCount === 0 && (result.subThresholdDiffPixelCount ?? 0) > 0) {
    result.suggestion = `${result.suggestion} 全差分が threshold 未満の低振幅差分です（影のぼかし・グラデーション・微細な色ズレの可能性）。`;
  }

  await recordComparison({
    comparisonId: result.comparisonId,
    sourceKey,
    result,
    captureWidth: result.normalization?.screenshotWidth,
    captureHeight: result.normalization?.screenshotHeight,
  });

  // ループガードの状態は停止判定を返した時点で捨てられる。捨てんと再実行が
  // 巻き添えで止まるためで、ガードとしては正しい。ただしそれだけやと
  // 「何回でどう詰めたか」が残らんので、消えん記録を別に積む。
  // 記録に失敗しても比較結果は成立するため、落とさず警告に留める。
  try {
    await recordConvergenceIteration({
      sourceKey,
      designSource: args.design_source,
      implementationUrl: args.screenshot_url,
      loopGuard,
      iteration: {
        comparisonId: result.comparisonId,
        comparisonConditions,
        matchRate: result.matchRate,
        diffPixelCount: result.diffPixelCount,
        regionCount,
        perceptibleDiffRatio,
        structuralVerdict: structuralReviewResult.verdict,
        status,
        timestamp: Date.now(),
        diffImagePath: result.diffImagePath,
      },
    });
  } catch (e: unknown) {
    console.warn(
      "[compare_design] convergence history save failed:",
      e instanceof Error ? e.message : e,
    );
  }

  // 成功後に使用ノードを記憶し、次回の自動補完に活かす。
  if (args.project_id && parsedDesignSource.type === "figma_url" && resolvedNodeId) {
    try {
      await setLastUsedNode(
        args.project_id,
        parsedDesignSource.fileKey,
        resolvedNodeId,
        figmaRootNode?.name,
      );
    } catch (e: unknown) {
      console.warn(
        "[compare_design] last-used node save failed:",
        e instanceof Error ? e.message : e,
      );
    }
  }

  return {
    parsedDesignSource,
    result,
    sourceKey,
  };
}
