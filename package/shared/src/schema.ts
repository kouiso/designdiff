// =============================================================================
// FigDiff Zod Schemas
// Runtime validation schemas for all shared types
// =============================================================================

import { z } from "zod";

import { ComparisonConditionsReportSchema } from "./comparison-conditions.js";
import { VerificationContextSchema } from "./verification-context.js";

// --- Frame Schema ---

export const FrameSchema = z.object({
  id: z.string(),
  name: z.string(),
  width: z.number().positive(),
  height: z.number().positive(),
});

// --- Design Token Schema ---

export const DesignTokenSchema = z.object({
  nodeId: z.string(),
  nodeName: z.string(),
  nodeType: z.string(),
  property: z.string(),
  value: z.union([z.string(), z.number()]),
  unit: z.string().optional(),
});

// --- Node Inspection Schemas ---

export const NodeLayoutSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
  layoutMode: z.enum(["HORIZONTAL", "VERTICAL", "NONE"]).optional(),
  paddingTop: z.number().optional(),
  paddingRight: z.number().optional(),
  paddingBottom: z.number().optional(),
  paddingLeft: z.number().optional(),
  itemSpacing: z.number().optional(),
  primaryAxisAlign: z.string().optional(),
  counterAxisAlign: z.string().optional(),
});

export const NodeFillSchema = z.object({
  type: z.enum([
    "SOLID",
    "GRADIENT_LINEAR",
    "GRADIENT_RADIAL",
    "GRADIENT_ANGULAR",
    "GRADIENT_DIAMOND",
    "IMAGE",
  ]),
  color: z.string().optional(),
  opacity: z.number().min(0).max(1).optional(),
  gradientStops: z
    .array(
      z.object({
        position: z.number(),
        color: z.string(),
      }),
    )
    .optional(),
});

export const NodeStrokeSchema = z.object({
  color: z.string(),
  weight: z.number().nonnegative(),
  align: z.enum(["INSIDE", "OUTSIDE", "CENTER"]),
});

export const BorderRadiusSchema = z.object({
  topLeft: z.number().nonnegative(),
  topRight: z.number().nonnegative(),
  bottomRight: z.number().nonnegative(),
  bottomLeft: z.number().nonnegative(),
});

export const NodeEffectSchema = z.object({
  type: z.enum(["DROP_SHADOW", "INNER_SHADOW", "LAYER_BLUR", "BACKGROUND_BLUR"]),
  color: z.string().optional(),
  offset: z.object({ x: z.number(), y: z.number() }).optional(),
  radius: z.number().nonnegative(),
  spread: z.number().optional(),
});

export const NodeAppearanceSchema = z.object({
  fills: z.array(NodeFillSchema),
  strokes: z.array(NodeStrokeSchema),
  borderRadius: BorderRadiusSchema.optional(),
  opacity: z.number().min(0).max(1),
  blendMode: z.string(),
  effects: z.array(NodeEffectSchema),
});

export const NodeTypographySchema = z.object({
  fontFamily: z.string(),
  fontWeight: z.number(),
  fontSize: z.number().positive(),
  lineHeight: z.union([z.number().positive(), z.literal("AUTO")]),
  letterSpacing: z.number(),
  textAlign: z.enum(["LEFT", "CENTER", "RIGHT", "JUSTIFIED"]),
  textDecoration: z.enum(["NONE", "UNDERLINE", "STRIKETHROUGH"]),
  textContent: z.string(),
});

export const ChildNodeSummarySchema = z.object({
  nodeId: z.string(),
  nodeName: z.string(),
  nodeType: z.string(),
  visible: z.boolean().optional(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
});

export const NodeInspectionSchema = z.object({
  nodeId: z.string(),
  nodeName: z.string(),
  nodeType: z.string(),
  visible: z.boolean().optional(),
  layout: NodeLayoutSchema,
  appearance: NodeAppearanceSchema,
  typography: NodeTypographySchema.optional(),
  cssSuggestion: z.string(),
  childrenSummary: z.array(ChildNodeSummarySchema),
});

// --- Parsed Design Input Schema ---

export const ParsedDesignInputSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("figma_url"),
    fileKey: z.string().min(1),
    nodeId: z.string().optional(),
    version: z.string().optional(),
  }),
  z.object({
    type: z.literal("local_path"),
    filePath: z.string().min(1),
  }),
]);

// --- Compare Design Result Schema ---

export const DiffRegionSchema = z.object({
  id: z.number().int().nonnegative(),
  bounds: z.object({
    x: z.number().nonnegative(),
    y: z.number().nonnegative(),
    width: z.number().positive(),
    height: z.number().positive(),
  }),
  diffPixelCount: z.number().int().nonnegative(),
  nearbyNodeIds: z.array(z.string()),
  nearbyNodeNames: z.array(z.string()),
});

export const ClusterTelemetrySchema = z.object({
  requestedMode: z.enum(["auto", "grid", "flood"]),
  usedMode: z.enum(["grid", "flood"]),
  fallbackUsed: z.boolean(),
  fallbackReason: z
    .enum([
      "grid-empty-with-diff",
      "wall-budget-exceeded",
      "region-count-exceeded",
      "hot-cell-ratio-exceeded",
    ])
    .optional(),
  wallMs: z.number().nonnegative(),
  budgetMs: z.number().nonnegative().optional(),
  regionCount: z.number().int().nonnegative(),
});

// 差分が画面全体に広がると、領域分割は成立せず一定サイズのタイルしか作れない。
// そのタイルを差分領域として返すと「直す場所がタイルの数だけある」と読めてしまう。
// 分割できなかったという事実そのものを、別の形で返すための入れ物。
export const ClusterCollapseSchema = z.object({
  collapsed: z.literal(true),
  reason: z.enum([
    "grid-empty-with-diff",
    "wall-budget-exceeded",
    "region-count-exceeded",
    "hot-cell-ratio-exceeded",
  ]),
  // 分割を諦めた時点で作られていたタイルの数。位置の手がかりにはならない。
  coarseTileCount: z.number().int().nonnegative(),
  message: z.string(),
  // 空で返すと「分割できなかったが、確認することも無い」という読み方ができてしまう。
  checks: z.array(z.string()).min(1),
});

export const GridSummaryCellSchema = z.object({
  row: z.number().int().nonnegative(),
  col: z.number().int().nonnegative(),
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  diffPixels: z.number().int().nonnegative(),
  totalPixels: z.number().int().nonnegative(),
  matchRate: z.number().min(0).max(100),
});

export const GridSummarySchema = z.object({
  rows: z.number().int().positive(),
  cols: z.number().int().positive(),
  cells: z.array(GridSummaryCellSchema),
});

// --- Completion Criteria Schema (v4: AI-driven PASS/FAIL structure) ---

export const CompletionCriterionSchema = z.object({
  required: z.number(),
  current: z.number(),
  // UNCERTAIN は「判定の確からしさが足りず人間レビューへ回した」状態。
  // FAIL と同じにすると、直しようのないものを直し続けろという指示になる。
  status: z.enum(["PASS", "FAIL", "UNCERTAIN"]),
  blocking: z.boolean().optional(),
  note: z.string().optional(),
});

export const CompletionCriteriaSchema = z.object({
  structuralReview: CompletionCriterionSchema,
  conditionsReview: CompletionCriterionSchema.optional(),
  wholeImageStructure: CompletionCriterionSchema.optional(),
  // 判定器が pass と言っているのに画素の大半が違う状態を検出する行。
  consistencyReview: CompletionCriterionSchema.optional(),
  // 色と文字を値そのもので突き合わせた行。使えなかったときは UNCERTAIN で残し、
  // 「見ていない」ことが読み手に伝わるようにする。
  tokenReview: CompletionCriterionSchema.optional(),
  // 同幅・異高の入力で宣言された位置アンカーを検査した行。
  // anchors 未指定の比較では行自体を出さない。
  anchorReview: CompletionCriterionSchema.optional(),
  matchRate: CompletionCriterionSchema,
  diffPixelCount: CompletionCriterionSchema,
  remainingIssues: CompletionCriterionSchema,
});

// --- FigDiff v2 Diff Report Schema (P1) ---

export const DiffBoundingBoxSchema = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number().nonnegative(),
  h: z.number().nonnegative(),
});

export const DiffIssueKindSchema = z.enum([
  "color",
  "position",
  "size",
  "missing",
  "extra",
  "typography",
]);

export const DiffSeveritySchema = z.enum(["critical", "major", "minor"]);

export const DiffEvidenceSchema = z.object({
  signal: z.string(),
  value: z.number(),
  threshold: z.number(),
  expected: z.unknown(),
  actual: z.unknown(),
  figmaFileKey: z.string().optional(),
  figmaNodeId: z.string().optional(),
  figmaPageName: z.string().optional(),
});

export const DiffIssueSchema = z.object({
  regionId: z.string(),
  bbox: DiffBoundingBoxSchema,
  kind: DiffIssueKindSchema,
  severity: DiffSeveritySchema,
  evidence: DiffEvidenceSchema,
  figmaNodeId: z.string().optional(),
  suggestedCssFix: z.string().optional(),
});

export const RegionScoreSchema = z.object({
  regionId: z.string(),
  bbox: DiffBoundingBoxSchema,
  figmaNodeId: z.string().optional(),
  // "root" は比較対象そのものを指す行。子の行と一緒に集計すると同じ画素を
  // 二重に数えるため、重み付けと見出しの集計からは外す。局所比較で
  // 「対象ノードが見つからない」を出さないために、行としては必ず持たせる。
  scope: z.enum(["section", "root"]).optional(),
  // まとめた際に下へ隠れた兄弟のID。直し先を辿れなくしないために残す。
  overlappingNodeIds: z.array(z.string()).optional(),
  structure: z.number().min(0).max(1),
  color: z.number().nonnegative(),
  shape: z.number().nonnegative(),
  layout: z.number().nonnegative(),
  textureScore: z.number().min(0).max(1).optional(),
  // クラスタ bbox 面積に占める差分画素の割合。疎な輪郭クラスタで採点が
  // 薄まる度合いを読み取る補助シグナル (Issue #58)。クラスタ行にのみ付く。
  diffPixelDensity: z.number().min(0).max(1).optional(),
  // セクション行の救済証拠。セクション内の差分クラスタ全てが
  // rasterization_tolerance 下の合格水準を満たしたかの内訳。
  diffClusterCoverage: z
    .object({
      clusterCount: z.number().int().positive(),
      explainedCount: z.number().int().nonnegative(),
      unscoredCount: z.number().int().positive().optional(),
      residualColor: z.number().nonnegative().optional(),
      unexplainedPerceptibleDiff: z.boolean().optional(),
    })
    .optional(),
  // 落とすと「なぜ critical になったか」が結果から辿れなくなる。
  flatColorMismatch: z
    .object({
      designHex: z.string(),
      screenshotHex: z.string(),
      maxChannelDelta: z.number().nonnegative(),
    })
    .optional(),
  glyphEdgeRasterization: z
    .object({
      classification: z.literal("glyph-edge-rasterization"),
      changedPixelCount: z.number().int().positive(),
      sharedCorePixelCount: z.number().int().positive(),
      backgroundHex: z.string(),
      screenshotBackgroundHex: z.string().optional(),
      foregroundHex: z.string(),
    })
    .optional(),
  localAlignment: z
    .object({
      dx: z.number(),
      dy: z.number(),
      structure: z.number().min(0).max(1),
      color: z.number().nonnegative(),
      residualGlyphEdge: z.boolean().optional(),
      residualFlatColorMatch: z.boolean().optional(),
    })
    .optional(),
  localDisplacement: z
    .object({
      classification: z.literal("local-displacement"),
      dx: z.number().int(),
      dy: z.number().int(),
      unalignedDeltaE: z.number().nonnegative(),
      alignedDeltaE: z.number().nonnegative(),
      strongMismatchRatio: z.number().min(0).max(1),
      evaluatedPixelCount: z.number().int().positive(),
      alignedTokenMatch: z.boolean(),
    })
    .optional(),
  textReflow: z
    .object({
      classification: z.literal("text-block-reflow"),
      changedPixelCount: z.number().int().positive(),
      backgroundHex: z.string(),
      foregroundHex: z.string(),
      inkCoverageDelta: z.number().nonnegative(),
      designComponentCount: z.number().int().nonnegative(),
      screenshotComponentCount: z.number().int().nonnegative(),
      designLineCount: z.number().int().nonnegative(),
      screenshotLineCount: z.number().int().nonnegative(),
      memberRegionIds: z.array(z.string()).min(1),
    })
    .optional(),
  sameTokenRasterization: z
    .object({
      classification: z.literal("same-token-rasterization"),
      changedPixelCount: z.number().int().positive(),
      backgroundHex: z.string(),
      screenshotBackgroundHex: z.string().optional(),
      foregroundHex: z.string(),
      inkCoverageDelta: z.number().min(0).max(1),
      inkLimit: z.number().min(0).max(1),
      proofHalo: z.number().int().nonnegative().optional(),
      contentOffset: z
        .object({
          dx: z.number(),
          dy: z.number(),
          peak: z.number().min(-1).max(1),
          clippedX: z.boolean().optional(),
          clippedY: z.boolean().optional(),
          ambiguous: z.boolean().optional(),
          // 周期走査を実行できなかった理由。曖昧と併せて残す。
          periodicityUnchecked: z.enum(["fft-window-too-large", "fft-masked-window"]).optional(),
        })
        .optional(),
      // 細ストローク緩和段の証明印 (designdiff#243)。厳格段とは別の拘束
      // (共通軸・足跡比・新規強インク率) で検分したことを区別できるよう、
      // 使った数値を診断として残す。
      thinStroke: z
        .object({
          footprintRatio: z.number().min(1),
          newStrongRatio: z.number().min(0).max(1),
          edgeExchangeBalance: z.number().min(0).max(1).optional(),
          skeletonInsideContainment: z.number().min(0).max(1).optional(),
          skeletonNearContainment: z.number().min(0).max(1).optional(),
          skeletonOverlap: z.number().min(0).max(1).optional(),
          skeletonPixelCount: z.number().int().nonnegative().optional(),
          shotOffsetDx: z.number().int(),
          shotOffsetDy: z.number().int(),
        })
        .optional(),
      multiToken: z
        .object({
          familyCount: z.number().int().positive(),
          minimumNearContainment: z.number().min(0).max(1),
          minimumCoverageRatio: z.number().min(0).max(1),
          families: z
            .array(
              z.object({
                designHex: z.string(),
                screenshotHex: z.string(),
                dx: z.number().int(),
                dy: z.number().int(),
              }),
            )
            .optional(),
        })
        .optional(),
      horizontalRule: z.literal(true).optional(),
      shapeComponent: z
        .object({
          dx: z.number().int(),
          dy: z.number().int(),
          nearContainment: z.number().min(0).max(1),
          overlap: z.number().min(0).max(1),
          massRatio: z.number().min(0).max(1),
          recolored: z.boolean(),
          matchedComponentCount: z.number().int().positive().optional(),
        })
        .optional(),
    })
    .optional(),
  rasterProofCoverage: z
    .object({
      sourceRegionId: z.string(),
      proofHalo: z.number().int().nonnegative(),
    })
    .optional(),
  edgeStraddle: z
    .object({
      classification: z.literal("edge-straddle-rasterization"),
      changedPixelCount: z.number().int().positive(),
      straddleCoverage: z.number().min(0).max(1),
      designLowHex: z.string(),
      designHighHex: z.string(),
      screenshotLowHex: z.string(),
      screenshotHighHex: z.string(),
    })
    .optional(),
  // weight 置換を検出した印。救済証明ではなく、逆に AA/折返し証明を
  // 止める根拠として残す。
  fontWeightSubstitution: z.boolean().optional(),
  textureResampling: z
    .object({
      classification: z.literal("texture-resampling"),
      changedPixelCount: z.number().int().positive(),
      textureScore: z.number().min(0).max(1),
      structure: z.number().min(0).max(1),
      shape: z.number().min(0).max(1),
    })
    .optional(),
});

export const WeightedAggregateSchema = z.object({
  weightedStructure: z.number().min(0).max(1),
  weightedColor: z.number().nonnegative(),
  totalWeight: z.number().nonnegative(),
});

export const ScaleAxisStatusSchema = z.enum(["detected", "none", "unmeasured"]);

export const AlignmentSchema = z.object({
  translation: z.object({
    x: z.number(),
    y: z.number(),
  }),
  source: z.enum(["none", "auto", "explicit", "verified-system-ui"]).optional(),
  applied: z.boolean().optional(),
  baselineResidual: z.number().nonnegative().optional(),
  correctedResidual: z.number().nonnegative().optional(),
  scale: z.object({
    x: z.number(),
    y: z.number(),
  }),
  scaleOffset: z
    .object({
      x: z.number(),
      y: z.number(),
    })
    .optional(),
  scaleStatus: z
    .object({
      x: ScaleAxisStatusSchema,
      y: ScaleAxisStatusSchema,
    })
    .optional(),
  rotation: z.number(),
  confidence: z.number().min(0).max(1),
  residual: z.number().nonnegative(),
  captureShift: z
    .object({
      dy: z.number().int(),
      startY: z.number().int().nonnegative(),
      endY: z.number().int().nonnegative(),
      supportBandCount: z.number().int().positive(),
    })
    .optional(),
  regionResiduals: z
    .array(
      z.object({
        regionId: z.string(),
        residual: z.number().min(0).max(1),
      }),
    )
    .optional(),
});

export const DiffVerdictSchema = z.enum(["pass", "fail", "inconclusive"]);

export const StructuralAssessmentSchema = z.object({
  metric: z.literal("ssim-contrast-structure-area-v1"),
  score: z.number().min(0).max(1).nullable(),
  evaluatedPixelCount: z.number().int().nonnegative(),
  excludedPixelCount: z.number().int().nonnegative(),
  passThreshold: z.number().min(0).max(1),
  failThreshold: z.number().min(0).max(1),
  verdict: DiffVerdictSchema,
  rationale: z.string(),
});

export const DiffReportSchema = z.object({
  alignment: AlignmentSchema,
  regionScores: z.array(RegionScoreSchema),
  issues: z.array(DiffIssueSchema),
  weightedAggregate: WeightedAggregateSchema.optional(),
  structuralAssessment: StructuralAssessmentSchema.optional(),
  aggregateVerdict: DiffVerdictSchema,
  rationale: z.string(),
  // 知覚できる差 (ΔE2000 > 2) を持つ画素の割合。pixelmatch の threshold にも
  // profile にも依存しない、判定と独立した証拠として持つ。
  perceptibleDiffRatio: z.number().min(0).max(1).optional(),
  // 採点件数の上限で行にならなかった差分クラスタが、採点済みの行の外に持つ面積 (画素)。
  // 無いときはキーごと出さない。構造一致率の見出しが未採点の差分面を一致に数えないために使う。
  unscoredDiffArea: z.number().nonnegative().optional(),
});

export const CritiqueConcernSchema = z.enum([
  "regression",
  "oscillation",
  "plateau",
  "healthy",
  "capture-changed",
]);

export const CritiqueNoteSchema = z.object({
  concern: CritiqueConcernSchema,
  worstDeltaSection: z.string().optional(),
  advice: z.string(),
});

// --- Comparison Confidence Layer (Pre-flight / Normalization / Diagnosis / Headline) ---
// 「near-100% のミスマッチはほぼ常に実装差分ではなく設定ミス」という観察に基づき、
// ツール自身が誤設定を検知・説明するためのメタ情報。計測ロジックには手を入れず、
// 既存シグナル (regionScores / 正規化結果) を集約して提示する。

export const PreflightWarningCodeSchema = z.enum([
  "width_mismatch",
  "aspect_ratio_mismatch",
  "crop_out_of_bounds",
  "crop_stale",
  "blank_frame",
  // ノードが未指定のとき前回使用したノードを自動補完したことを通知する。
  "last_used_node",
  "logical_physical_width",
  // 指定ノードが今の Figma に無く、キャッシュ画像で比較していることを通知する。
  "design_node_missing",
  "figma_export_hidden_blank",
  "figma_export_background_missing",
  "comparison_conditions_mismatch",
]);

export const PreflightSeveritySchema = z.enum(["info", "warning", "critical"]);

export const PreflightWarningSchema = z.object({
  code: PreflightWarningCodeSchema,
  severity: PreflightSeveritySchema,
  message: z.string(),
  suggestedFix: z.string().optional(),
});

export const PreflightReportSchema = z.object({
  warnings: z.array(PreflightWarningSchema),
});

export const FigmaExportReportSchema = z.object({
  conditions: z.object({
    contentsOnly: z.boolean(),
    useAbsoluteBounds: z.boolean(),
    scale: z.number().positive(),
    version: z.string().optional(),
  }),
  nodeVisible: z.boolean().optional(),
  opaqueFillExpected: z.boolean(),
  uniformRaster: z.boolean(),
  interiorTransparentRatio: z.number().min(0).max(1),
  warnings: z.array(PreflightWarningSchema),
});

export const NormalizationReportSchema = z.object({
  designNativeWidth: z.number().int().nonnegative(),
  designNativeHeight: z.number().int().nonnegative(),
  screenshotWidth: z.number().int().nonnegative(),
  screenshotHeight: z.number().int().nonnegative(),
  cropApplied: z.boolean(),
  containResized: z.boolean(),
  // contain 正規化で適用された最終スケール。1 から大きく外れると寸法ミスマッチのサイン。
  appliedScale: z.number().nonnegative(),
  // 同幅で design だけが少し縦に長いとき、縮小せずスクリーンショットの下端に
  // 足した行数。この行は実装側に存在しない内容として差分に数える。
  // 縮小 (contain) した比較や高さが揃っている比較ではキー自体を出さない。
  screenshotBottomPaddingRows: z.number().int().positive().optional(),
  // project の cropRegion 設定なしに、スクショがdesignフレーム高を超えた分を
  // ツールが自動でフレーム範囲へcropしたか。人間がcropRegionを手設定する
  // 手間を無くすための自動化 (#237系: 真の完成に向けた手動介入の自動化)。
  autoCropped: z.boolean().optional(),
  cropRegion: z
    .object({
      x: z.number(),
      y: z.number(),
      width: z.number().nonnegative(),
      height: z.number().nonnegative(),
    })
    .optional(),
  // 比較処理で使った縮小後の座標。cropRegion は native 座標を返すため、
  // 作業画素の原点やサイズが必要な診断だけこちらを使う。
  workingCropRegion: z
    .object({
      x: z.number(),
      y: z.number(),
      width: z.number().nonnegative(),
      height: z.number().nonnegative(),
    })
    .optional(),
  cropSource: z.enum(["none", "explicit-project", "auto"]).optional(),
});

// スクロール結合で撮ったときの内訳。1画面に収まらない画面を比較したとき、
// 「何枚繋いだか」「下端まで届いたか」を出さないと、途中までの画像を
// 完全な1枚として扱ってしまう。
export const ScrollCaptureReportSchema = z.object({
  captureCount: z.number().int().positive(),
  stitchedWidth: z.number().int().positive(),
  stitchedHeight: z.number().int().positive(),
  /** 繋ぐ前の1画面の寸法。向きの判定はこちらを使う。繋いだ後は必ず縦長になる。 */
  viewportWidth: z.number().int().positive(),
  viewportHeight: z.number().int().positive(),
  /** 全フレームで固定だった帯。繋いだ画像には1回だけ入っている。 */
  fixedHeaderHeight: z.number().int().nonnegative(),
  fixedFooterHeight: z.number().int().nonnegative(),
  /** 各隣接ペアで捨てた重なり行数。fling で実送り量が指令からずれた時の切り分けに使う。 */
  overlaps: z.array(z.number().int().nonnegative()),
  reachedBottom: z.boolean(),
  /** 撮影上限で打ち切ったか。true のとき繋いだ画像はコンテンツの途中まで。 */
  truncatedAtCaptureLimit: z.boolean(),
  /** 1回送っても画面が変わらんかったか。1画面ぶんしか撮れとらんことを意味する。 */
  didNotScroll: z.boolean(),
  /** 撮り始める前に上端まで戻せたか。false のとき画像は画面の途中から始まる。 */
  startedAtTop: z.boolean(),
  /** 固定帯の判定を捨てた、近似で繋いだ等、結果を疑う理由になる注記。 */
  notes: z.array(z.string()),
});

export const ComparisonHeadlineSchema = z.object({
  structureMatch: z.number().min(0).max(100),
  colorOnlyRegions: z.number().int().nonnegative(),
  structuralRegions: z.number().int().nonnegative(),
  headline: z.string(),
});

export const DiagnosisVerdictSchema = z.enum(["clean", "real_diff", "likely_misconfig"]);

export const DiagnosisCauseCodeSchema = z.enum([
  "width_mismatch",
  "crop_compression",
  "aspect_mismatch",
  "global_color_shift",
  "blank_or_wrong_node",
  "figma_export_conditions",
  "comparison_conditions",
]);

export const DiagnosisCauseSchema = z.object({
  code: DiagnosisCauseCodeSchema,
  confidence: z.number().min(0).max(1),
  message: z.string(),
  suggestedFix: z.string(),
  classification: z
    .enum(["full_page_vs_viewport", "wrong_frame_or_misconfig", "mild_aspect_mismatch"])
    .optional(),
});

export const ComparisonDiagnosisSchema = z.object({
  verdict: DiagnosisVerdictSchema,
  likelyMisconfig: z.boolean(),
  rankedCauses: z.array(DiagnosisCauseSchema),
  headline: z.string(),
});

export const LoopGuardReasonSchema = z.enum([
  "no-regression",
  "regression",
  "max-steps",
  "uncertain",
  "continue",
]);

// 自走ループの停止判定。compare_design が呼び出し履歴から反復回数と
// 収束状況を評価して続行/停止を返す。
// AI は `stop` だけを判定材料にし、`matchRate` や status を勝手に再解釈しない。
export const LoopGuardReportSchema = z.object({
  stop: z.boolean(),
  step: z.number().int().positive(),
  maxSteps: z.number().int().positive(),
  remainingSteps: z.number().int().nonnegative(),
  reason: LoopGuardReasonSchema,
  message: z.string(),
  // 既存クライアントとの互換 (非推奨)
  iteration: z.number().int().positive().optional(),
  decision: z.enum(["continue", "stop"]).optional(),
});

// --- 収束履歴 (Convergence History) ---
// ループガードの状態 (~/.figdiff/loop-state) は、停止判定を返した時点で捨てられる。
// 捨てんと、人が原因を直して再実行しても TTL のあいだ停止を返し続けるためで、
// ガードとしては正しい。ただしそのせいで「AI が何回で、どう詰めていったか」が
// どこにも残らず、あとから振り返れん。ガードの状態とは別に、消えん記録を持つ。

/** 自走ループ1反復ぶんの記録。 */
export const ConvergenceIterationSchema = z.object({
  comparisonId: z.string(),
  comparisonConditions: ComparisonConditionsReportSchema.optional(),
  // 画面は 0〜100 の一致率として描く。範囲外を通すと、あり得ん点数が出る。
  matchRate: z.number().min(0).max(100),
  diffPixelCount: z.number().int().nonnegative().optional(),
  regionCount: z.number().int().nonnegative().optional(),
  // matchRate は文字の縁のぼかしで動くので、人が見て分かる差の割合を併記する。
  // 割合なので 0〜1。
  perceptibleDiffRatio: z.number().min(0).max(1).optional(),
  structuralVerdict: DiffVerdictSchema,
  status: z.enum(["PASS", "FAIL", "UNCERTAIN"]),
  timestamp: z.number(),
  /** その反復の差分画像。残っていれば前後を並べて見られる。 */
  diffImagePath: z.string().optional(),
});

/** 同じ比較対象に対する一続きの修正キャンペーン。停止判定が出た時点で閉じる。 */
export const ConvergenceCampaignSchema = z.object({
  campaignId: z.string(),
  sourceKey: z.string(),
  designSource: z.string().optional(),
  implementationUrl: z.string().optional(),
  startedAt: z.number(),
  updatedAt: z.number(),
  endedAt: z.number().optional(),
  endReason: LoopGuardReasonSchema.optional(),
  endMessage: z.string().optional(),
  iterations: z.array(ConvergenceIterationSchema),
});

/** sourceKey 単位のキャンペーン履歴ファイルの中身。 */
export const ConvergenceHistorySchema = z.object({
  sourceKey: z.string(),
  campaigns: z.array(ConvergenceCampaignSchema),
});

export const ToastBandCandidateSchema = z.object({
  x: z.number().nonnegative(),
  y: z.number().nonnegative(),
  width: z.number().positive(),
  height: z.number().positive(),
  contrast: z.number().nonnegative(),
  position: z.enum(["top", "bottom"]),
});

// --- Token Diff Schemas ---
// 色・文字は画素を数えるより、実装が実際に使っている値そのものを比べるほうが正確。
// 画素経路はアンチエイリアス (文字の縁のぼかし) の影響を必ず受けるので、
// 「#FCFCFC と #FFFFFF のどちらが正しいか」のような差を安定して言い当てられない。

/** 実装側 DOM の1要素から採取した見た目の値。座標はページ左上を原点とする。 */
export const DomElementStyleSchema = z.object({
  tag: z.string(),
  text: z.string().optional(),
  x: z.number(),
  y: z.number(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
  color: z.string().optional(),
  backgroundColor: z.string().optional(),
  fontSize: z.number().optional(),
  fontWeight: z.number().optional(),
  fontFamily: z.string().optional(),
  lineHeight: z.number().optional(),
  letterSpacing: z.number().optional(),
});

export const TokenMismatchSchema = z.object({
  property: z.string(),
  nodeId: z.string(),
  nodeName: z.string(),
  designValue: z.string(),
  implValue: z.string(),
  severity: DiffSeveritySchema,
  /** 実装側の該当矩形 (スクリーンショット座標)。人が場所を特定するために出す。 */
  region: DiffBoundingBoxSchema.optional(),
});

export const TokenDiffReportSchema = z.object({
  /** 突合を試みた Figma ノード数。 */
  comparedNodeCount: z.number().int().nonnegative(),
  matchedNodeCount: z.number().int().nonnegative(),
  unmatchedNodeCount: z.number().int().nonnegative(),
  /** 対応付けできなかった割合。高いほどこの経路の判定は当てにならない。 */
  unmatchedRatio: z.number().min(0).max(1),
  checkedPropertyCount: z.number().int().nonnegative(),
  mismatches: z.array(TokenMismatchSchema),
  /** unmatchedRatio が閾値以下で、合否の根拠として使える状態か。 */
  reliable: z.boolean(),
  /** 使えない場合に、なぜ画素経路へ落としたかを人の言葉で残す。 */
  demotionReason: z.string().optional(),
});

/** どの経路が最終的な合否を決めたか。無言で劣化させないために必ず載せる。 */
export const VerdictRouteSchema = z.enum(["token-diff", "anchor", "pixel"]);

// --- Anchor Region Schema ---
// 同幅・異高の入力に対して、ピクセル一致ではなく位置整合を検めるための宣言。
// 縦伸びする画面では contain-resize + 画素比較が「比率配置の正しい実装」と
// 「上寄せ固定のままの不正な実装」を区別できないため、呼び出し側が
// 領域ごとの位置規則を宣言して合否の根拠にする。
export const AnchorModeSchema = z.enum([
  // 上端を高さ比で写像する (期待 y = region.y * screenshotHeight / designHeight)。
  "top-ratio",
  // 下端からの距離を保存する (期待下端 = screenshotHeight - (designHeight - region下端))。
  "bottom-fixed",
]);

export const AnchorRegionSchema = z.object({
  // design_source の画像ピクセル座標 (Figma エクスポート画像またはローカル画像の実ピクセル)。
  x: z.number().nonnegative(),
  y: z.number().nonnegative(),
  width: z.number().positive(),
  height: z.number().positive(),
  mode: AnchorModeSchema,
  label: z.string().optional(),
  // 位置ズレの許容 (px)。丸めやアンチエイリアス由来の1px差を呑むため既定は2。
  tolerancePx: z.number().nonnegative().optional(),
});

export const AnchorCheckStatusSchema = z.enum([
  "pass",
  "fail",
  // 宣言領域をスクリーンショット内で同定できなかった。位置規則を検査できないので
  // fail-closed の方針で合否を落とす側に倒し、「見つからなかった」事実だけ区別して出す。
  "unmatched",
]);

export const AnchorCheckResultSchema = z.object({
  // 呼び出し側が宣言した領域 (design 画像ピクセル座標)。
  region: z.object({
    x: z.number().nonnegative(),
    y: z.number().nonnegative(),
    width: z.number().positive(),
    height: z.number().positive(),
  }),
  mode: AnchorModeSchema,
  label: z.string().optional(),
  tolerancePx: z.number().nonnegative(),
  // 規則が要求する上端位置 (比較座標系 = crop 後のスクリーンショット空間)。
  expectedY: z.number().nullable(),
  // スクリーンショット内で同定した実際の上端位置。unmatched なら null。
  matchedY: z.number().nullable(),
  offsetPx: z.number().nullable(),
  // テンプレート照合の輝度平均絶対差 (0-255)。小さいほど一致品質が高い。
  matchScore: z.number().nullable(),
  status: AnchorCheckStatusSchema,
  // unmatched / fail のとき、何が起きたかを人の言葉で残す。
  reason: z.string().optional(),
});

export const AnchorCheckReportSchema = z.object({
  // 幅が一致しない等で評価自体を行えなかったとき false。理由は reason に残す。
  evaluated: z.boolean(),
  reason: z.string().optional(),
  anchors: z.array(AnchorCheckResultSchema),
  verdict: z.enum(["pass", "fail"]).optional(),
});

export const CompareDesignResultSchema = z
  .object({
    // UNCERTAIN: 判定の確からしさを損なう条件 (設定ミス疑い / 構造判定 inconclusive)
    // が検出された状態。PASS でも FAIL でもなく「人間のレビューが必要」を意味する。
    status: z.enum(["PASS", "FAIL", "UNCERTAIN"]).optional(),
    comparisonId: z.string(),
    matchRate: z.number().min(0).max(100),
    diffPixelCount: z.number().int().nonnegative(),
    // diffPixelCount が 0 のときだけ返す。pixelmatch を threshold=0 で再走し、
    // 「threshold を下げれば差分として数えられる」画素だけを数えたもの
    // (AA 検出で除外される画素は含まない)。影のぼかし・グラデーションのような
    // 低振幅の広域差分は diffPixelCount=0 / PASS でもここに残る (designdiff#218)。
    subThresholdDiffPixelCount: z.number().int().nonnegative().optional(),
    // ignoreRegions が画像全体を覆うケースでは 0 が正当。
    totalPixelCount: z.number().int().nonnegative(),
    remainingIssues: z.number().int().nonnegative().optional(),
    diffRegions: z.array(DiffRegionSchema),
    totalRegionCount: z.number().int().nonnegative().optional(),
    returnedRegionCount: z.number().int().nonnegative().optional(),
    regionsTruncated: z.boolean().optional(),
    regionsDetailPath: z.string().optional(),
    completionCriteria: CompletionCriteriaSchema.optional(),
    nextAction: z.string().optional(),
    suggestion: z.string(),
    clusterTelemetry: ClusterTelemetrySchema.optional(),
    clusterCollapse: ClusterCollapseSchema.optional(),
    gridSummary: GridSummarySchema.optional(),
    diffReport: DiffReportSchema.optional(),
    critique: CritiqueNoteSchema.optional(),
    preflight: PreflightReportSchema.optional(),
    normalization: NormalizationReportSchema.optional(),
    ignoreRegionResolution: z
      .object({
        coordinateContext: z.lazy(() => IgnoreRegionCoordinateContextSchema),
        appliedIds: z.array(z.string()),
        incompatibleIds: z.array(z.string()),
        legacyIds: z.array(z.string()),
        effectiveCanvas: z.lazy(() => ImageDimensionsSchema).optional(),
        effectiveRegions: z.array(z.lazy(() => IgnoreRegionSchema)).optional(),
        maskedPixelCount: z.number().int().nonnegative().optional(),
        maskSha256: z
          .string()
          .regex(/^[0-9a-f]{64}$/)
          .optional(),
      })
      .optional(),
    comparisonConditions: ComparisonConditionsReportSchema.optional(),
    figmaExport: FigmaExportReportSchema.optional(),
    // capture_scroll でスクロール結合したときだけ入る。
    scrollCapture: ScrollCaptureReportSchema.optional(),
    diagnosis: ComparisonDiagnosisSchema.optional(),
    comparisonHeadline: ComparisonHeadlineSchema.optional(),
    loopGuard: LoopGuardReportSchema.optional(),
    // 実機スクショに写り込む帯 (開発時のトースト等) のマスク候補。
    // 自動では適用しない。画素だけではトーストと正しい暗色帯を区別できないため。
    toastBandCandidates: z.array(ToastBandCandidateSchema).optional(),
    tokenDiff: TokenDiffReportSchema.optional(),
    /** 合否を決めた経路。token-diff が働いたときだけ "token-diff"。 */
    verdictRoute: VerdictRouteSchema.optional(),
    // anchors 引数を指定した比較でのみ入る。未指定なら項目自体が無い。
    anchorCheck: AnchorCheckReportSchema.optional(),
    // 画素の比較に使った色差しきい値。利用者が変えられる画面 (desktop) だけが入れる。
    threshold: z.number().min(0).max(1).optional(),
    verificationContext: VerificationContextSchema.optional(),
    diffImagePath: z.string().optional(),
    diffImageBase64: z.string().optional(),
  })
  .superRefine((result, ctx) => {
    // 分割できなかったと言いながら領域も返すと、受け取る側はどちらを信じてよいか
    // 分からなくなる。両立しない組み合わせは、作られた時点で弾く。
    if (result.clusterCollapse && result.diffRegions.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["diffRegions"],
        message: "clusterCollapse がある結果では diffRegions を空にしてください",
      });
    }
  });

// --- Crop Region Schema ---

export const CropRegionSchema = z.object({
  x: z.number().nonnegative(),
  y: z.number().nonnegative(),
  width: z.number().positive(),
  height: z.number().positive(),
});

// --- Ignore Region Schema ---
// マスク用矩形。compare_design 実行時に、この矩形内のピクセルは
// 差分検出から除外し、分母 (totalPixelCount) からも引いて
// 「評価対象領域のみ」の matchRate を計算する。
// 用途: 既知の意図的差分 (WP 原文 vs Figma プレースホルダ、
// アンチエイリアス / フォントヒンティング差、Google Map 埋め込み等)
// を false-positive から除外する。
export const IgnoreRegionSchema = z.object({
  x: z.number().nonnegative(),
  y: z.number().nonnegative(),
  width: z.number().positive(),
  height: z.number().positive(),
  label: z.string().optional(),
});

export const IgnoreRegionCoordinateContextSchema = z
  .object({
    canvas_width: z.number().int().positive(),
    canvas_height: z.number().int().positive(),
    design_original_width: z.number().int().positive(),
    design_original_height: z.number().int().positive(),
    screenshot_original_width: z.number().int().positive(),
    screenshot_original_height: z.number().int().positive(),
    file_key: z.string().min(1).optional(),
    node_id: z.string().min(1).optional(),
    crop_region: z
      .object({
        x: z.number().nonnegative(),
        y: z.number().nonnegative(),
        width: z.number().positive(),
        height: z.number().positive(),
      })
      .optional(),
  })
  .strict();

export const IgnoreRegionConfigEntrySchema = IgnoreRegionSchema.extend({
  id: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  frame_name: z.string().optional(),
  note: z.string().optional(),
  coordinate_context: IgnoreRegionCoordinateContextSchema.optional(),
}).strict();

export const IgnoreRegionConfigFileSchema = z
  .object({
    version: z.literal(1),
    regions: z.array(IgnoreRegionConfigEntrySchema),
  })
  .strict();

export const IgnoreRegionResolutionSchema = z.object({
  coordinateContext: IgnoreRegionCoordinateContextSchema,
  appliedIds: z.array(z.string()),
  incompatibleIds: z.array(z.string()),
  legacyIds: z.array(z.string()),
  effectiveCanvas: z
    .object({ width: z.number().int().positive(), height: z.number().int().positive() })
    .optional(),
  effectiveRegions: z.array(IgnoreRegionSchema).optional(),
  maskedPixelCount: z.number().int().nonnegative().optional(),
  maskSha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});

// --- Design Source Schema (v4: Figma URL or local image per page) ---

export const DesignSourceSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("figma"),
    id: z.string(),
    label: z.string(),
    figmaUrl: z.string(),
    fileKey: z.string(),
    nodeId: z.string().optional(),
    frameName: z.string().optional(),
  }),
  z.object({
    type: z.literal("local_image"),
    id: z.string(),
    label: z.string(),
    filePath: z.string(),
  }),
]);

// --- Project Page Schema (v4: one page = one URL path + N design sources) ---

export const ProjectPageSchema = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  designSources: z.array(DesignSourceSchema),
});

// --- Project Schema (v4: implementation URL + pages) ---

export const ProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  implementationUrl: z.string(),
  pages: z.array(ProjectPageSchema),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
});

// --- Figma Token Schema ---

export const FigmaTokenSchema = z
  .string()
  .min(20)
  .regex(/^figd_/, "Figma token must start with 'figd_'");

export const ImageDimensionsSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

export const FigmaOAuthTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().int().positive(),
  token_type: z.string().optional(),
  scope: z.string().optional(),
});

export const FigmaAuthStateSchema = z.object({
  mode: z.enum(["oauth", "pat", "none"]),
  expiresAt: z.number().optional(),
});

/**
 * 時間で並んだフレーム列の比較結果。
 *
 * 1枚ごとの合否と、設計の時刻に対する実装の時刻のズレを分けて持つ。
 * ズレを測っていない場合に0を返すと、測った結果と見分けが付かんようになるので、
 * 測ったかどうかを別の項目で必ず示す。
 */
export const FrameComparisonSchema = z.object({
  atMs: z.number().int().nonnegative(),
  screenshotPath: z.string(),
  status: z.enum(["PASS", "FAIL", "UNCERTAIN"]),
  matchRate: z.number().min(0).max(1),
  comparisonId: z.string(),
  diffImagePath: z.string().optional(),
});

export const FrameAlignmentSchema = z.object({
  designAtMs: z.number().int().nonnegative(),
  matchedAtMs: z.number().int().nullable(),
  driftMs: z.number().int().nullable(),
  mismatchRate: z.number().min(0).max(1).nullable(),
  reason: z.string().optional(),
});

export const TemporalVerdictSchema = z.object({
  status: z.enum(["PASS", "FAIL", "UNCERTAIN"]),
  rationale: z.string(),
  maxAbsDriftMs: z.number().nullable(),
  orderViolation: z.boolean(),
});

export const CompareAnimationResultSchema = z
  .object({
    frames: z.array(FrameComparisonSchema),
    alignments: z.array(FrameAlignmentSchema),
    temporal: TemporalVerdictSchema,
    driftMeasured: z.boolean(),
    driftUnmeasuredReason: z.string().optional(),
    evidencePaths: z.array(z.string()),
    frameTimeSource: z.enum(["seek", "wall-clock"]).optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.driftMeasured && value.temporal.maxAbsDriftMs !== null) {
      ctx.addIssue({
        code: "custom",
        message: "時刻のズレを測っていないのに、ズレの値が入っています。",
        path: ["temporal", "maxAbsDriftMs"],
      });
    }
    if (!value.driftMeasured && value.driftUnmeasuredReason === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "時刻のズレを測っていない場合は、その理由が要ります。",
        path: ["driftUnmeasuredReason"],
      });
    }
  });
