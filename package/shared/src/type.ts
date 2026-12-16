// =============================================================================
// FigDiff Shared Types
// All types defined per document.md Section 3.4
// Types are derived from Zod schemas for runtime validation
// =============================================================================

import {
  type AnchorCheckReportSchema,
  type AnchorCheckResultSchema,
  type AnchorCheckStatusSchema,
  type AnchorModeSchema,
  type AnchorRegionSchema,
  type BorderRadiusSchema,
  type ChildNodeSummarySchema,
  type ClusterCollapseSchema,
  type ClusterTelemetrySchema,
  type CompareDesignResultSchema,
  type ComparisonDiagnosisSchema,
  type ComparisonHeadlineSchema,
  type CompletionCriteriaSchema,
  type CompletionCriterionSchema,
  type CritiqueNoteSchema,
  type CropRegionSchema,
  type DesignSourceSchema,
  type DesignTokenSchema,
  type DiagnosisCauseCodeSchema,
  type DiagnosisCauseSchema,
  type DiagnosisVerdictSchema,
  type DiffRegionSchema,
  type DomElementStyleSchema,
  type FigmaAuthStateSchema,
  type FigmaExportReportSchema,
  type FigmaOAuthTokenResponseSchema,
  type FigmaTokenSchema,
  type FrameSchema,
  type GridSummaryCellSchema,
  type GridSummarySchema,
  type IgnoreRegionConfigEntrySchema,
  type IgnoreRegionConfigFileSchema,
  type IgnoreRegionCoordinateContextSchema,
  type IgnoreRegionSchema,
  type ImageDimensionsSchema,
  type ConvergenceCampaignSchema,
  type ConvergenceHistorySchema,
  type ConvergenceIterationSchema,
  type LoopGuardReasonSchema,
  type LoopGuardReportSchema,
  type NodeAppearanceSchema,
  type NodeEffectSchema,
  type NodeFillSchema,
  type NodeInspectionSchema,
  type NodeLayoutSchema,
  type NodeStrokeSchema,
  type NodeTypographySchema,
  type NormalizationReportSchema,
  type StructuralAssessmentSchema,
  type ParsedDesignInputSchema,
  type PreflightReportSchema,
  type PreflightSeveritySchema,
  type PreflightWarningCodeSchema,
  type PreflightWarningSchema,
  type ProjectPageSchema,
  type ProjectSchema,
  type ScrollCaptureReportSchema,
  type TokenDiffReportSchema,
  type TokenMismatchSchema,
  type VerdictRouteSchema,
} from "./schema.js";

import type { z } from "zod";

// --- Design Provider Interface ---

export interface DesignProvider {
  name: string;
  listFrames(fileUrl: string): Promise<Frame[]>;
  getFrameImage(fileUrl: string, frameId: string, scale: number): Promise<Uint8Array>;
  getDesignTokens(fileUrl: string, frameId: string, depth: number): Promise<DesignToken[]>;
  inspectNode(fileUrl: string, nodeId: string): Promise<NodeInspection>;
}

// --- Frame ---

export type Frame = z.infer<typeof FrameSchema>;

// --- Design Token ---

export type DesignToken = z.infer<typeof DesignTokenSchema>;

// --- Node Inspection (Figma Dev Mode-like detail) ---

export type NodeInspection = z.infer<typeof NodeInspectionSchema>;
export type NodeLayout = z.infer<typeof NodeLayoutSchema>;
export type NodeAppearance = z.infer<typeof NodeAppearanceSchema>;
export type NodeFill = z.infer<typeof NodeFillSchema>;
export type NodeStroke = z.infer<typeof NodeStrokeSchema>;
export type BorderRadius = z.infer<typeof BorderRadiusSchema>;
export type NodeEffect = z.infer<typeof NodeEffectSchema>;
export type NodeTypography = z.infer<typeof NodeTypographySchema>;
export type ChildNodeSummary = z.infer<typeof ChildNodeSummarySchema>;

// --- Design Input Parsing ---

export type ParsedDesignInput = z.infer<typeof ParsedDesignInputSchema>;

// --- Compare Design Result (Phase 2+, type defined ahead) ---

export type CompareDesignResult = z.infer<typeof CompareDesignResultSchema>;
export type LoopGuardReport = z.infer<typeof LoopGuardReportSchema>;
export type LoopGuardReason = z.infer<typeof LoopGuardReasonSchema>;
export type ConvergenceIteration = z.infer<typeof ConvergenceIterationSchema>;
export type ConvergenceCampaign = z.infer<typeof ConvergenceCampaignSchema>;
export type ConvergenceHistory = z.infer<typeof ConvergenceHistorySchema>;
export type DiffRegion = z.infer<typeof DiffRegionSchema>;

// --- Token Diff (色・文字を数値で突き合わせる経路) ---

export type DomElementStyle = z.infer<typeof DomElementStyleSchema>;
export type TokenMismatch = z.infer<typeof TokenMismatchSchema>;
export type TokenDiffReport = z.infer<typeof TokenDiffReportSchema>;
export type VerdictRoute = z.infer<typeof VerdictRouteSchema>;

export type ClusterTelemetry = z.infer<typeof ClusterTelemetrySchema>;
export type ClusterCollapse = z.infer<typeof ClusterCollapseSchema>;
export type GridSummary = z.infer<typeof GridSummarySchema>;
export type GridSummaryCell = z.infer<typeof GridSummaryCellSchema>;

// --- Comparison Confidence Layer ---

export type PreflightWarningCode = z.infer<typeof PreflightWarningCodeSchema>;
export type PreflightSeverity = z.infer<typeof PreflightSeveritySchema>;
export type PreflightWarning = z.infer<typeof PreflightWarningSchema>;
export type PreflightReport = z.infer<typeof PreflightReportSchema>;
export type StructuralAssessment = z.infer<typeof StructuralAssessmentSchema>;

export type FigmaExportReport = z.infer<typeof FigmaExportReportSchema>;

export type NormalizationReport = z.infer<typeof NormalizationReportSchema>;
export type ScrollCaptureReport = z.infer<typeof ScrollCaptureReportSchema>;
export type ComparisonHeadline = z.infer<typeof ComparisonHeadlineSchema>;
export type DiagnosisVerdict = z.infer<typeof DiagnosisVerdictSchema>;
export type DiagnosisCauseCode = z.infer<typeof DiagnosisCauseCodeSchema>;
export type DiagnosisCause = z.infer<typeof DiagnosisCauseSchema>;
export type ComparisonDiagnosis = z.infer<typeof ComparisonDiagnosisSchema>;

// --- Crop Region (Phase 2+) ---

export type CropRegion = z.infer<typeof CropRegionSchema>;

// --- Ignore Region (PR #57) ---

export type IgnoreRegion = z.infer<typeof IgnoreRegionSchema>;
export type IgnoreRegionCoordinateContext = z.infer<typeof IgnoreRegionCoordinateContextSchema>;
export type IgnoreRegionConfigEntry = z.infer<typeof IgnoreRegionConfigEntrySchema>;
export type IgnoreRegionConfigFile = z.infer<typeof IgnoreRegionConfigFileSchema>;

// --- Anchor Region (同幅・異高の位置整合検査) ---

export type AnchorMode = z.infer<typeof AnchorModeSchema>;
export type AnchorRegion = z.infer<typeof AnchorRegionSchema>;
export type AnchorCheckStatus = z.infer<typeof AnchorCheckStatusSchema>;
export type AnchorCheckResult = z.infer<typeof AnchorCheckResultSchema>;
export type AnchorCheckReport = z.infer<typeof AnchorCheckReportSchema>;

// --- Project (v4: implementation URL + pages + design sources) ---

export type Project = z.infer<typeof ProjectSchema>;
export type ProjectPage = z.infer<typeof ProjectPageSchema>;
export type DesignSource = z.infer<typeof DesignSourceSchema>;

// --- Completion Criteria (v4: AI-driven PASS/FAIL) ---

export type CompletionCriterion = z.infer<typeof CompletionCriterionSchema>;
export type CompletionCriteria = z.infer<typeof CompletionCriteriaSchema>;

// --- Figma Token ---

export type FigmaToken = z.infer<typeof FigmaTokenSchema>;

// --- Figma OAuth ---

export type FigmaOAuthTokenResponse = z.infer<typeof FigmaOAuthTokenResponseSchema>;
export type FigmaAuthState = z.infer<typeof FigmaAuthStateSchema>;

// --- Image Dimensions ---

export type ImageDimensions = z.infer<typeof ImageDimensionsSchema>;

// --- FigDiff v2 Diff Report (P1) ---

export type DiffIssueKind = "color" | "position" | "size" | "missing" | "extra" | "typography";

export type DiffSeverity = "critical" | "major" | "minor";

export interface DiffEvidence {
  signal: string;
  value: number;
  threshold: number;
  expected: unknown;
  actual: unknown;
  figmaFileKey?: string;
  figmaNodeId?: string;
  figmaPageName?: string;
}

export interface DiffBoundingBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DiffIssue {
  regionId: string;
  bbox: DiffBoundingBox;
  kind: DiffIssueKind;
  severity: DiffSeverity;
  evidence: DiffEvidence;
  figmaNodeId?: string;
  suggestedCssFix?: string;
}

export interface RegionScore {
  regionId: string;
  bbox: DiffBoundingBox;
  // P2 では figmaRootNode.children 由来の region に Figma node id を付与する。
  figmaNodeId?: string;
  // "root" は比較対象そのものを指す行。子の行と範囲が重なるので集計からは外す。
  // 局所比較で「対象ノードが見つからない」を出さないために、行としては必ず持たせる。
  scope?: "section" | "root";
  // 同じ位置・同じ大きさの兄弟をまとめたとき、下に隠れた層のID。
  // 落とすと、重なりの下側で起きた崩れの直し先へ辿れなくなる。
  overlappingNodeIds?: string[];
  structure: number;
  color: number;
  shape: number;
  layout: number;
  textureScore?: number;
  // pixelmatch クラスタ由来の行だけに入る差分密度 (diffPixelCount / bbox 面積)。
  // 1px 枠線の色違いのような疎なクラスタは、bbox 内の未変化画素に平均系の採点
  // (color / structure) が薄まる。読む側がどの程度薄まっているかをスコアとは
  // 独立に判断できるようにするためのシグナル (Issue #58)。
  diffPixelDensity?: number;
  // セクション行 (bbox を次の兄弟まで引き伸ばした採点単位) の救済証拠。
  // セクション内の pixelmatch 差分クラスタすべてが rasterization_tolerance
  // 下の合格水準を満たし、クラスタ外の残差が critical 閾値を下回るときに限り、
  // セクションの広面積平均に残る差分は説明済みとして扱う。
  diffClusterCoverage?: {
    clusterCount: number;
    explainedCount: number;
    // 採点上限で regionScores に載らなかったクラスタ数。この分は証明できない。
    unscoredCount?: number;
    // クラスタ bbox を除いたセクション画素の平均 ΔE2000。ノード木の無い比較の
    // フレーム残差と同じ物差し。全クラスタが説明済みのときだけ測る。
    residualColor?: number;
    // residualColor が critical 閾値 (2) 以上なら true。true または未計測なら
    // 救済しない。false のときだけクラスタ網羅救済を許す。
    unexplainedPerceptibleDiff?: boolean;
  };
  // 両側がベタ面のときだけ入る。ΔE2000 が閾値を下回るトークン1段のズレを捕まえる。
  flatColorMismatch?: {
    designHex: string;
    screenshotHex: string;
    maxChannelDelta: number;
  };
  // 背景・前景トークンと不透明core形状が一致し、中間alphaだけが違う文字縁。
  glyphEdgeRasterization?: {
    classification: "glyph-edge-rasterization";
    changedPixelCount: number;
    sharedCorePixelCount: number;
    backgroundHex: string;
    // 片側正規化を使った細ストローク証明だけに残る screenshot 側背景。
    screenshotBackgroundHex?: string;
    foregroundHex: string;
  };
  // ±3px 以内の平行移動で構造が救済水準まで復元できた領域の診断。
  // 全体補正 (resolveAlignment) では拾えない「カード内の文字が1-2pxずれる」
  // ような局所シフトを、内容物の不一致と区別するために残す (designdiff#230)。
  localAlignment?: {
    // screenshot を (dx, dy) ずらすと design と一致する向きのオフセット。
    dx: number;
    dy: number;
    // 最良オフセット位置で測り直した SSIM と平均ΔE2000。
    structure: number;
    color: number;
    // オフセット位置の残差分がグリフ縁だけで構成されるなら true。
    // ラスタライザ差の確証になり、残った色誤差を実トークン違いと区別する。
    residualGlyphEdge?: boolean;
    // 整列後の位置で両側がベタ面同色と証明されたときだけ true。
    // ずれたままの位置で出した flat_region_color critical と、
    // 「同じ帯が平行移動した」差分を区別する (designdiff#230)。
    residualFlatColorMatch?: boolean;
  };
  // 同一 bg/fg トークン・近いトポロジ・近いインク量であることが4拘束で
  // 証明された領域の診断。ラスタライザ差で画素が一致しないだけで、
  // 要素レベルでは同じ内容物が同じ位置に描かれている (designdiff#230)。
  sameTokenRasterization?: {
    classification: "same-token-rasterization";
    changedPixelCount: number;
    backgroundHex: string;
    screenshotBackgroundHex?: string;
    foregroundHex: string;
    inkCoverageDelta: number;
    inkLimit: number;
    // 証明に使った cluster 周囲の halo。旧レポートには無いので任意。
    proofHalo?: number;
    // 証明は平行移動に不変なので、内容物のずれ量を別に測って残す。
    contentOffset?: {
      dx: number;
      dy: number;
      peak: number;
      clippedX?: boolean;
      clippedY?: boolean;
      ambiguous?: boolean;
      // 周期走査を実行できなかった理由。曖昧と併せて残し、確定ずれとして
      // 扱わせない。glyph-edge-raster.ts の ContentOffset と同じ選択肢を保つ。
      periodicityUnchecked?: "fft-window-too-large" | "fft-masked-window";
    };
    // 細ストローク緩和段の証明印。厳格段と区別できるよう、実測値を残す。
    thinStroke?: {
      footprintRatio: number;
      newStrongRatio: number;
      // 強インク差が両方向へ出る割合。サブピクセル被覆差と一方向の拡幅を分ける。
      edgeExchangeBalance?: number;
      // 細い側の中心線が太い側の足跡へ載る割合。1px 許容を含む割合も併記する。
      skeletonInsideContainment?: number;
      skeletonNearContainment?: number;
      // 細い側の中心線が太い側の中心線へ 1px 以内で対応する割合。
      skeletonOverlap?: number;
      skeletonPixelCount?: number;
      shotOffsetDx: number;
      shotOffsetDy: number;
    };
    // 複数色族ごとの形状一致で証明した経路の診断。
    multiToken?: {
      familyCount: number;
      minimumNearContainment: number;
      minimumCoverageRatio: number;
      families?: {
        designHex: string;
        screenshotHex: string;
        dx: number;
        dy: number;
      }[];
    };
    // 全幅区切り線の行プロファイル証明。窓内の全差分を軸検分しないので、
    // 証明範囲を隣接クラスタへ伝播しない印として残す。
    horizontalRule?: true;
    shapeComponent?: {
      dx: number;
      dy: number;
      nearContainment: number;
      overlap: number;
      massRatio: number;
      recolored: boolean;
      matchedComponentCount?: number;
    };
  };
  // strict/thin-stroke の証明窓に完全に含まれる隣接クラスタ。
  // 証明は窓の全差分を検分済みなので、小さく割れただけのクラスタを
  // 未証明として二重に critical へ上げない。multi-token は検分済みの
  // 色族へ載る差分だけへ限って伝播し、水平線・孤立形状の証明は伝播しない。
  rasterProofCoverage?: {
    sourceRegionId: string;
    proofHalo: number;
  };
  // weight 置換を検出した印。救済証明ではなく、逆に AA/折返し証明を
  // 止める根拠として残す。
  fontWeightSubstitution?: boolean;
  // 写真系テクスチャ領域のリサンプル差。両側が写真様・±3px平行移動で
  // 縁トポロジ一致・構造一致したときだけ付く (designdiff#239)。
  // 同一コンテンツを別スケーラで描いた差分は画素ごとに大きくずれるが
  // 縁と構造は保存されるため、トークン証明の無い領域でも実害と区別できる。
  textureResampling?: {
    classification: "texture-resampling";
    changedPixelCount: number;
    textureScore: number;
    structure: number;
    shape: number;
  };
  // 差分画素が「両側画像の同じ位置にある強縁」の ±2px 以内に85%以上載り、
  // 暗側/明側の端点色が両側で一致する領域の診断 (designdiff#239)。
  // 平坦背景でも写真全体のリサンプルでもない、グリフ縁や角丸縁のような
  // 局所縁上の AA 差だけで構成される差分を実害と区別する。
  edgeStraddle?: {
    classification: "edge-straddle-rasterization";
    changedPixelCount: number;
    straddleCoverage: number;
    designLowHex: string;
    designHighHex: string;
    screenshotLowHex: string;
    screenshotHighHex: string;
  };
  // 1-5px 幅の差分領域が、両側にある同じ線・縁の ±3px 平行移動だけで
  // 説明できると、周囲へ広げた窓の突き合わせで証明された領域の診断。
  // 枠線や区切り線がずれた位置で「ベタ面の色違い」に見える差分を、
  // 片側にしか無い要素や塗り違いと区別する (designdiff#243)。
  localDisplacement?: {
    classification: "local-displacement";
    dx: number;
    dy: number;
    unalignedDeltaE: number;
    alignedDeltaE: number;
    strongMismatchRatio: number;
    evaluatedPixelCount: number;
    // 整列後の残差が一様なトークン段差 (どの差分画素も同じ向きの
    // ±2 以上のずれ) でないとき true。位置の変位は事実でも、段差が
    // 残る領域の色の救済には使えない (designdiff#243)。
    alignedTokenMatch: boolean;
  };
  // テキストブロックの行折り返し差。同一 bg/fg トークン・総インク量・
  // 行バンド数・インク連結成分数が全て一致したときだけ付く (designdiff#230)。
  // グリフが行をまたいで移動するためトポロジ拘束は入れない。
  textReflow?: {
    classification: "text-block-reflow";
    changedPixelCount: number;
    backgroundHex: string;
    foregroundHex: string;
    inkCoverageDelta: number;
    designComponentCount: number;
    screenshotComponentCount: number;
    designLineCount: number;
    screenshotLineCount: number;
    // 結合窓の証明を共有する cluster の regionId 一覧 (自身を含む)。
    // 折り返し差分は cluster 単位では証明できないので、どの窓で証明したか
    // を残す。発行する minor issue は先頭メンバーにだけ付ける。
    memberRegionIds: string[];
  };
}

/**
 * セクション行のクラスタ網羅救済が成立しているか。
 *
 * セクションの bbox は次の兄弟まで引き伸ばされるため、細い線 1 本のズレ
 * でも全面積の平均系スコアが落ちる。実際の差分は pixelmatch クラスタに
 * 局在しており、そのすべてが rasterization_tolerance 下の合格水準を満た
 * しているなら、セクションに残った差分はクラスタ側の証明で説明済みと
 * みなせる。クラスタが 1 件も無いセクションは救済しない。閾値未満の
 * 広範な色ずれはクラスタを作らないため、「説明済み」と断定する材料が
 * 無いからです。
 */
const isDiffClusterCoverageComplete = (score: RegionScore): boolean => {
  const coverage = score.diffClusterCoverage;
  return (
    coverage !== undefined &&
    coverage.clusterCount > 0 &&
    coverage.explainedCount === coverage.clusterCount &&
    coverage.unexplainedPerceptibleDiff === false
  );
};

// セクションの網羅判定が「説明できない差分あり」を出している間は、
// そのセクション自身へ付いた狭い証明で広い残差を消してはいけない。
// 形状証明は対象成分の周囲だけを検分するため、無関係な背景差まで
// 同じ行の残差から外れると未計測になる。証明は診断として残し、
// 合否は網羅判定へ委ねる。
const blocksRegionLevelProofSuppression = (score: RegionScore): boolean => {
  const coverage = score.diffClusterCoverage;
  return coverage !== undefined && !isDiffClusterCoverageComplete(score);
};

/**
 * 領域の採点に使う構造値。局所シフトで救済された領域はオフセット位置の
 * スコアを返す。そうでなければ元の値をそのまま使う。
 */
export const effectiveRegionStructure = (score: RegionScore, honorSameToken = false): number => {
  // 4拘束の同一トークン証明がある領域は、opt-in (rasterization_tolerance)
  // された比較だけ構造一致として採点する。既定では従来契約 (画素差は
  // FAIL) を維持し、診断フィールドは証拠として残るだけにする。
  const honorProofs = honorSameToken && !blocksRegionLevelProofSuppression(score);
  if (
    honorProofs &&
    (score.sameTokenRasterization !== undefined ||
      score.textReflow !== undefined ||
      score.textureResampling !== undefined ||
      score.edgeStraddle !== undefined ||
      score.rasterProofCoverage !== undefined ||
      score.localDisplacement !== undefined ||
      isDiffClusterCoverageComplete(score))
  ) {
    return 1;
  }
  return score.localAlignment !== undefined
    ? Math.max(score.structure, score.localAlignment.structure)
    : score.structure;
};

/**
 * 領域の採点に使う色差。局所シフトで救済された領域は、ズレたまま測ると
 * グリフ縁の非重複が色誤差として過大に出るため、オフセット位置で測った値を使う。
 */
export const effectiveRegionColor = (score: RegionScore, honorSameToken = false): number => {
  // 同一トークン証明のある領域の残存ΔEはトークン誤差ではなく
  // ラスタライザの被覆差。opt-in 時だけ色誤差としては採点しない。
  // 変位証明は位置の事実なのでトークン一致までは保証せず、整列後に
  // トークン段差が残る領域は元の色差を採点に戻す (designdiff#243)。
  const honorProofs = honorSameToken && !blocksRegionLevelProofSuppression(score);
  if (
    honorProofs &&
    (score.sameTokenRasterization !== undefined ||
      score.textReflow !== undefined ||
      score.textureResampling !== undefined ||
      score.edgeStraddle !== undefined ||
      score.rasterProofCoverage !== undefined ||
      score.localDisplacement?.alignedTokenMatch === true ||
      isDiffClusterCoverageComplete(score))
  ) {
    return 0;
  }
  return score.localAlignment?.color ?? score.color;
};

/**
 * layout スコアは未実装。定義が決まっていないので 0 のままにする。
 *
 * 合否の判定はこの値を読んでいない。決めていない数字を入れると、読む側は
 * 測った結果だと受け取る。名前を付けて「意図した 0」だと分かる形にする。
 */
export const UNIMPLEMENTED_LAYOUT_SCORE = 0;

// pass 期待の Gate1 実測では root 残差が最大 0.11938、局所 drift では section
// 残差が最小 0.547 だった。ラスタライズ差を通さず、説明できない大きな位置差を
// 落とす境界として 0.15 を置く。超えたときだけ fail にし、境界値は fail にしない。
export const POSITION_RESIDUAL_FAIL_THRESHOLD = 0.15;

/**
 * 1軸の倍率をどう決めたか。
 *
 * - "detected": 平行移動だけより違って見える画素が 15% 以上減る倍率を見つけた。
 *   倍率の誤差は、192px 以上の軸で SCALE_DETECTION_TOLERANCE (0.01) 以内が目安。
 *   輪郭の位置が足りない軸は detected にせず unmeasured にする。保証ではない。
 * - "none": 測ったが、0.8〜1.25 倍の範囲に平行移動より良く説明する倍率は無かった。
 *   scale は 1。
 * - "unmeasured": 測れなかった。軸が短い (SCALE_MIN_AXIS_LENGTH 未満)、輪郭が無い、
 *   輪郭の位置が足りない、全画素が ignoreMask で外れた、伸縮の山が 0.8〜1.25 倍の外にある、
 *   比べる全ての写し方で設計の内側を指す画素が標本点の半分に満たない、呼び出し側が
 *   倍率の計測を省いた、のどれか。
 *   scale は 1 だが、伸縮が無いという意味ではない。
 */
export type ScaleAxisStatus = "detected" | "none" | "unmeasured";

export interface Alignment {
  // 設計の画素 (x, y) を撮影の (x + translation.x, y + translation.y) へ動かす量。
  // 適用する画素 (alignedDesignPixels) と後段の採点窓は、この平行移動だけで決まる。
  translation: { x: number; y: number };
  source?: "none" | "auto" | "explicit" | "verified-system-ui";
  applied?: boolean;
  baselineResidual?: number;
  correctedResidual?: number;
  // 軸ごとの伸縮率。設計の連続座標 u (画素の左上が原点) が撮影の
  // scale * u + scaleOffset に写る。検出して報告するだけで適用はしない (#437)。
  // 1 は「0.8〜1.25 倍の範囲で平行移動より良く説明する伸縮が見つからなかった」か
  // 「測れなかった」のどちらかで、伸縮が無いと確かめた値ではない。どちらかは
  // scaleStatus で読む。1 以外のときだけ scaleOffset を載せる。
  scale: { x: number; y: number };
  // scale と組になる移動量。translation とは別の値になる。translation は
  // 伸縮を考えない最良の平行移動で、伸縮のある画面ではその妥協点を指すため。
  scaleOffset?: { x: number; y: number };
  // 軸ごとに scale をどう決めたか。値の意味は ScaleAxisStatus を見る。
  // 位置合わせ (resolveAlignment) が作った値には必ず載る。古い報告には無い。
  scaleStatus?: { x: ScaleAxisStatus; y: ScaleAxisStatus };
  rotation: number;
  confidence: number;
  residual: number;
  // 全体位置合わせとは別に検出した、scrollable 区間だけの撮影ずれ。
  // 補正は採点前の撮影画素へ適用済みで、translation には残らない。
  captureShift?: {
    dy: number;
    startY: number;
    endY: number;
    supportBandCount: number;
  };
  // regionScores の各行と同じ regionId で、採点に使った (位置合わせ適用後の)
  // 画素の不一致の割合を residual と同じ単位で持つ。平行移動を適用した回は、
  // 設計を動かして空いた縁の帯 (平行移動で説明済みの差) を数えない。
  // 測れる画素が無い行は載せない。
  // regionScores[].localAlignment とは併存させる。localAlignment は ±3px の
  // 局所探索で救済できたかの診断で、effectiveStructure / effectiveColor が読む。
  // こちらは全体の位置合わせが各領域でどれだけ説明できたかの計測で、
  // 閾値を超えた行は computeVerdict が fail にする。
  regionResiduals?: { regionId: string; residual: number }[];
}

export type DiffVerdict = "pass" | "fail" | "inconclusive";

export interface DiffReport {
  // schema が既に返す未採点差分面。見出しでも一致面へ混ぜない。
  unscoredDiffArea?: number;
  alignment: Alignment;
  regionScores: RegionScore[];
  issues: DiffIssue[];
  weightedAggregate?: WeightedAggregate;
  structuralAssessment?: StructuralAssessment;
  aggregateVerdict: DiffVerdict;
  rationale: string;
  // 知覚できる差 (ΔE2000 > 2) を持つ画素の割合 (0..1)。
  // pixelmatch の threshold にも profile にも依存しない独立した証拠。
  perceptibleDiffRatio?: number;
}

export type CritiqueNote = z.infer<typeof CritiqueNoteSchema>;

export interface WeightedAggregate {
  weightedStructure: number;
  weightedColor: number;
  totalWeight: number;
}

const TEXTURE_WEIGHT_ALPHA = 0.7;
const PHOTO_LIKE_TEXTURE_THRESHOLD = 0.6;
const PHOTO_LIKE_WEIGHT_MULTIPLIER = 0.3;

const getTextureAdjustedWeight = (
  rawTotalArea: number,
  regionCount: number,
  score: RegionScore,
): number => {
  const rawArea = score.bbox.w * score.bbox.h;
  const baseWeight = rawTotalArea > 0 ? rawArea / rawTotalArea : 1 / regionCount;
  const textureScore = Math.min(1, Math.max(0, score.textureScore ?? 0));
  const scaledWeight = baseWeight * (1 - TEXTURE_WEIGHT_ALPHA * textureScore);

  if (textureScore > PHOTO_LIKE_TEXTURE_THRESHOLD) {
    return Math.min(scaledWeight, baseWeight * PHOTO_LIKE_WEIGHT_MULTIPLIER);
  }

  return scaledWeight;
};

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/**
 * 集計に使う行だけを選ぶ。
 *
 * 比較対象そのものを指す行 (scope: "root") は、子の行と範囲が重なる。
 * 一緒に集計すると同じ画素を二重に数えるので、子の行が1つでもあれば外す。
 * 子が無いときは root しか手掛かりが無いので、そのまま使う。
 */
export const selectScoringRegions = (regionScores: RegionScore[]): RegionScore[] => {
  const sections = regionScores.filter((score) => score.scope !== "root");
  return sections.length > 0 ? sections : regionScores;
};

// 残差は画素の不一致率で、位置ずれだけを直接区別しない。既に許容・証明済みの
// 行へ raw 残差を適用すると、rasterization tolerance の契約を打ち消してしまう。
const hasExplainedPositionResidual = (score: RegionScore, honorSameToken: boolean): boolean => {
  if (score.localAlignment !== undefined) {
    return true;
  }
  const honorProofs = honorSameToken && !blocksRegionLevelProofSuppression(score);
  return (
    honorProofs &&
    (score.sameTokenRasterization !== undefined ||
      score.textReflow !== undefined ||
      score.textureResampling !== undefined ||
      score.edgeStraddle !== undefined ||
      score.rasterProofCoverage !== undefined ||
      score.localDisplacement?.alignedTokenMatch === true ||
      isDiffClusterCoverageComplete(score))
  );
};

const selectPositionResidualRows = (
  report: Omit<DiffReport, "aggregateVerdict" | "rationale">,
  honorSameToken: boolean,
): { regionId: string; residual: number }[] => {
  const residualByRegionId = new Map(
    report.alignment.regionResiduals?.map((row) => [row.regionId, row.residual]) ?? [],
  );
  const measuredNodeRows = report.regionScores
    .filter(
      (score) =>
        score.scope !== "root" &&
        score.figmaNodeId !== undefined &&
        !hasExplainedPositionResidual(score, honorSameToken),
    )
    .map((score) => ({
      regionId: score.regionId,
      residual: residualByRegionId.get(score.regionId),
    }))
    .filter((row): row is { regionId: string; residual: number } => row.residual !== undefined);
  if (measuredNodeRows.length > 0) {
    return measuredNodeRows;
  }

  // root は子の行と同じ画素を重ねて数える。説明済みの行だけで構成される比較で
  // root へ逃げると、子で外したはずの残差を二重に復活させる。
  const nonRootRows = report.regionScores.filter((score) => score.scope !== "root");
  // 残差の行が無い node は、全面マスクや画面外で測っていない。測っていない行を
  // 未説明に数えると、救済済みの差だけの比較でも root の残差を復活させる。
  const hasUnexplainedNonRootRow = nonRootRows.some(
    (score) =>
      residualByRegionId.has(score.regionId) &&
      !hasExplainedPositionResidual(score, honorSameToken),
  );
  if (nonRootRows.length > 0 && !hasUnexplainedNonRootRow) {
    return [];
  }

  const rootRow = report.regionScores.find((score) => score.scope === "root");
  const rootResidual = rootRow ? residualByRegionId.get(rootRow.regionId) : undefined;
  return rootRow && rootResidual !== undefined
    ? [{ regionId: rootRow.regionId, residual: rootResidual }]
    : [];
};

const normalizeWeightedAggregate = (
  allRegionScores: RegionScore[],
  honorSameToken = false,
): WeightedAggregate => {
  const regionScores = selectScoringRegions(allRegionScores);
  if (regionScores.length === 0) {
    return {
      weightedStructure: 1,
      weightedColor: 0,
      totalWeight: 0,
    };
  }

  const rawTotalArea = regionScores.reduce((sum, score) => sum + score.bbox.w * score.bbox.h, 0);
  const adjustedWeights = regionScores.map((score) => {
    return getTextureAdjustedWeight(rawTotalArea, regionScores.length, score);
  });
  const adjustedTotalWeight = adjustedWeights.reduce((sum, weight) => sum + weight, 0);

  const aggregate = regionScores.reduce(
    (aggregate, score, index) => {
      const weight =
        adjustedTotalWeight > 0
          ? adjustedWeights[index] / adjustedTotalWeight
          : 1 / regionScores.length;

      aggregate.weightedStructure += weight * effectiveRegionStructure(score, honorSameToken);
      aggregate.weightedColor += weight * effectiveRegionColor(score, honorSameToken);
      aggregate.totalWeight = adjustedTotalWeight;
      return aggregate;
    },
    {
      weightedStructure: 0,
      weightedColor: 0,
      totalWeight: 0,
    },
  );

  return {
    ...aggregate,
    weightedStructure: clamp01(aggregate.weightedStructure),
  };
};

const usesTextureAdjustedWeights = (regionScores: RegionScore[]): boolean => {
  return regionScores.some((score) => (score.textureScore ?? 0) > 0);
};

const buildTextureRationaleSuffix = (regionScores: RegionScore[]): string => {
  if (!usesTextureAdjustedWeights(regionScores)) {
    return "";
  }

  return " with texture-adjusted weights active (alpha 0.700, photo-like cap 0.300)";
};

const buildWorstRegionEvidenceSuffix = (regionScores: RegionScore[]): string => {
  if (regionScores.length === 0) {
    return "";
  }

  const worstRegion = regionScores.reduce((worst, current) => {
    if (current.structure !== worst.structure) {
      return current.structure < worst.structure ? current : worst;
    }

    return current.color > worst.color ? current : worst;
  }, regionScores[0]);

  return `; weakest region ${worstRegion.regionId} (structure ${worstRegion.structure.toFixed(
    3,
  )}, color ΔE ${worstRegion.color.toFixed(3)}; lower=better, critical threshold 2)`;
};

const buildGlyphEdgeRationaleSuffix = (regionScores: RegionScore[]): string => {
  const glyphEdgeCount = regionScores.filter((score) => score.glyphEdgeRasterization).length;
  return glyphEdgeCount === 0
    ? ""
    : `; ${glyphEdgeCount} glyph-edge rasterization diagnostic region(s) retained in scoring`;
};

export const computeVerdict = (
  report: Omit<DiffReport, "aggregateVerdict" | "rationale">,
  honorSameToken = false,
): { verdict: DiffVerdict; rationale: string; weightedAggregate: WeightedAggregate } => {
  const hasCriticalIssue = report.issues.some((issue) => issue.severity === "critical");
  // P2 では region 面積で重み付けし、単一セクションの暴走で全体 verdict が即死しないようにする。
  const weightedAggregate = normalizeWeightedAggregate(report.regionScores, honorSameToken);
  // 理由の文面も集計と同じ行から作る。片方だけ全部の行を見ると、判定は子から
  // 出しているのに「いちばん悪いのは画面全体」と書く食い違いが起きる。
  const scoringRegions = selectScoringRegions(report.regionScores);
  const textureRationaleSuffix = buildTextureRationaleSuffix(scoringRegions);
  const worstRegionEvidenceSuffix = buildWorstRegionEvidenceSuffix(scoringRegions);
  const glyphEdgeRationaleSuffix = buildGlyphEdgeRationaleSuffix(report.regionScores);

  if (hasCriticalIssue) {
    return {
      verdict: "fail",
      rationale: `critical severity issue detected${worstRegionEvidenceSuffix}${textureRationaleSuffix}${glyphEdgeRationaleSuffix}`,
      weightedAggregate,
    };
  }

  const worstPositionalResidual = selectPositionResidualRows(report, honorSameToken).reduce<
    { regionId: string; residual: number } | undefined
  >(
    (worst, row) => (worst === undefined || row.residual > worst.residual ? row : worst),
    undefined,
  );
  if (
    worstPositionalResidual !== undefined &&
    worstPositionalResidual.residual > POSITION_RESIDUAL_FAIL_THRESHOLD
  ) {
    return {
      verdict: "fail",
      rationale: `positional residual ${worstPositionalResidual.residual.toFixed(3)} in region ${worstPositionalResidual.regionId} exceeds threshold ${POSITION_RESIDUAL_FAIL_THRESHOLD.toFixed(3)}${worstRegionEvidenceSuffix}${textureRationaleSuffix}${glyphEdgeRationaleSuffix}`,
      weightedAggregate,
    };
  }

  if (weightedAggregate.weightedStructure < 0.8) {
    return {
      verdict: "fail",
      rationale: `weighted structure score ${weightedAggregate.weightedStructure.toFixed(
        3,
      )} is below fail threshold 0.800 (weighted color ${weightedAggregate.weightedColor.toFixed(
        3,
      )}, totalWeight ${weightedAggregate.totalWeight.toFixed(3)})${worstRegionEvidenceSuffix}${textureRationaleSuffix}${glyphEdgeRationaleSuffix}`,
      weightedAggregate,
    };
  }

  if (weightedAggregate.weightedStructure >= 0.95 && weightedAggregate.weightedColor < 3) {
    return {
      verdict: "pass",
      // color は ΔE 相当の「差分量」を想定し、高いほど色差が大きい単位として扱う。
      rationale: `no critical issues, weighted structure score ${weightedAggregate.weightedStructure.toFixed(
        3,
      )} meets pass threshold, and weighted color difference ${weightedAggregate.weightedColor.toFixed(
        3,
      )} is below 3.000 (totalWeight ${weightedAggregate.totalWeight.toFixed(3)})${worstRegionEvidenceSuffix}${textureRationaleSuffix}${glyphEdgeRationaleSuffix}`,
      weightedAggregate,
    };
  }

  return {
    verdict: "inconclusive",
    rationale: `no fail condition met, but weighted structure score ${weightedAggregate.weightedStructure.toFixed(
      3,
    )} and weighted color difference ${weightedAggregate.weightedColor.toFixed(
      3,
    )} do not satisfy pass thresholds (totalWeight ${weightedAggregate.totalWeight.toFixed(
      3,
    )})${worstRegionEvidenceSuffix}${textureRationaleSuffix}${glyphEdgeRationaleSuffix}`,
    weightedAggregate,
  };
};
