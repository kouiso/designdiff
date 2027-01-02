export {
  ComparisonCampaignIdSchema,
  parseComparisonCampaignKey,
  scopeComparisonCampaign,
} from "./campaign-key.js";

export {
  ComparisonConditionsInputSchema,
  ComparisonConditionsReportSchema,
  CoordinateConditionsSchema,
  describeComparisonConditions,
  type ComparisonConditionsInput,
  type ComparisonConditionsReport,
} from "./comparison-conditions.js";

// Figma Client
export {
  collectNestedFrames,
  extractFrames,
  extractNestedFrames,
  extractPageFrames,
  FIGMA_NODE_NOT_FOUND_MARKER,
  FigmaApiError,
  FigmaClient,
  FigmaImageDimensionError,
  isTokenError,
  NoCacheStrategy,
  readPngSizeBase64,
  type BoundingBox,
  type FigmaAuthMode,
  type FigmaCacheStrategy,
  type FigmaColor,
  type FigmaDownloadedImage,
  type FigmaEffect,
  type FigmaFileResponse,
  type FigmaImagesResponse,
  type FigmaImageExportOptions,
  type FigmaNode,
  type FigmaNodesResponse,
  type FigmaPaint,
  type FigmaTypeStyle,
} from "./figma-client.js";

export {
  extractFigmaGeometryTree,
  FigmaGeometryBoxSchema,
  FigmaGeometryNodeSchema,
  FigmaGeometryTreeSchema,
  FigmaImageTransformSchema,
  mapFigmaGeometryToImage,
  resolveFigmaGeometryTarget,
  type FigmaGeometryExtraction,
  type FigmaGeometryNode,
  type FigmaGeometryTargetResolution,
  type FigmaGeometryTree,
  type FigmaImageTransform,
} from "./figma-geometry.js";

export {
  resolveFixtureVerifiedSystemUiTopInset,
  SystemUiFixtureMetadataSchema,
  type SystemUiFixtureMetadata,
} from "./verification-fixture.js";

// CSS Suggestion Generator
export { figmaColorToHex, generateCssSuggestion } from "./css-suggestion.js";

export {
  compareFixRegions,
  type FixRegionComparison,
  type FixSideEffect,
} from "./fix-region-comparison.js";

// MCP とデスクトップのデザイントークン抽出を同じ規則に揃える。
export { extractDesignTokens } from "./design-token-extractor.js";
export {
  applyIgnoreRegions,
  buildIgnoreMask,
  type IgnoreMaskResult,
} from "./ignore-region-mask.js";
export {
  classifyIgnoreRegionEntries,
  ignoreRegionContextEquals,
  type IgnoreRegionEntryClassification,
} from "./ignore-region-context.js";

// Figma Node → 検査結果への変換
export { transformNode } from "./transform-node.js";

// Node Matcher (diff region → Figma node)
export {
  boundingBoxArea,
  matchDiffRegionsToNodes,
  pointInBoundingBox,
} from "./node-matcher.js";

// Pixel Compare (desktop / MCP / plugin で同一の差分判定)
export { comparePixels, type PixelCompareOptions } from "./pixel-compare.js";

// Diff Clustering (pixelmatch output → regions)
export {
  clusterDiffPixels,
  clusterDiffPixelsGrid,
  clusterDiffPixelsGridDetailed,
  generateMatchSuggestion,
  type GridClusterOptions,
  type GridClusterResult,
} from "./diff-cluster.js";

// Signal
export { selfCritique } from "./self-critique.js";
export {
  computeMeanDeltaE2000,
  computePerceptibleDiffRatio,
  deltaE2000,
  PERCEPTIBLE_DELTA_E,
  PERCEPTIBLE_DIFF_CONTRADICTION_RATIO,
  srgbToLab,
} from "./signal/delta-e-2000.js";
export {
  detectDynamicRegions,
  detectDynamicRegionsAcrossSamples,
  DYNAMIC_CELL_SIZE,
  DYNAMIC_CHANNEL_TOLERANCE,
  type DetectDynamicRegionsOptions,
  type DynamicRegion,
} from "./signal/dynamic-region.js";
export {
  compareFlatRegionColor,
  detectFlatRegionColor,
  type FlatRegionColor,
  type FlatRegionColorComparison,
} from "./signal/flat-region-color.js";
export {
  blendAlphaAndResidual,
  classifyGlyphEdgeRasterization,
  classifySameTokenRasterization,
  classifySameTokenRasterizationDetailed,
  detectFontWeightSubstitution,
  estimateContentOffset,
  resolveRasterWindow,
  type ContentOffset,
  type GlyphEdgeRasterEvidence,
  type SameTokenRasterEvidence,
} from "./signal/glyph-edge-raster.js";
export {
  classifyTextReflow,
  type TextReflowEvidence,
} from "./signal/text-reflow.js";
export { computeHausdorff } from "./signal/hausdorff.js";
export {
  correctCaptureShiftPixels,
  detectCaptureShift,
  type CaptureShiftCorrection,
  type CaptureShiftEvidence,
} from "./signal/capture-shift.js";
export {
  buildAntiAliasedMask,
  type AntiAliasedMaskOptions,
} from "./signal/anti-aliased-mask.js";
export {
  classifyTextureResampling,
  type TextureResamplingEvidence,
} from "./signal/texture-resampling.js";
export {
  classifyEdgeStraddle,
  type EdgeStraddleEvidence,
} from "./signal/edge-straddle.js";
export {
  classifyLocalDisplacement,
  LOCAL_DISPLACEMENT_MAX_SHIFT_PX,
  LOCAL_DISPLACEMENT_MAX_THICKNESS_PX,
  type LocalDisplacementEvidence,
} from "./signal/local-displacement.js";
export {
  computeBestLocalAlignment,
  LOCAL_ALIGNMENT_MAX_SHIFT_PX,
  LOCAL_ALIGNMENT_RESCUE_STRUCTURE,
  type LocalAlignmentResult,
} from "./signal/local-alignment.js";
export {
  computeSsim,
  computeSsimForRegion,
  computeWholeImageStructure,
  type SsimRegion,
} from "./signal/ssim.js";
export {
  aggregateTemporalVerdict,
  alignFrame,
  DEFAULT_DRIFT_FAIL_MS,
  DEFAULT_DRIFT_WINDOW_MS,
  detectOrderViolation,
  MAX_FRAMES,
  parseFrameTimestamps,
  selectCandidates,
  type FrameAlignment,
  type FrameMismatch,
  type TemporalVerdict,
} from "./signal/temporal-align.js";
export { detectHighTextureRegion, measureTextureGradientScore } from "./signal/texture.js";
export {
  detectToastBands,
  type DetectToastBandsOptions,
  type ToastBandCandidate,
} from "./signal/toast-band.js";
export {
  ALIGNMENT_IMPROVEMENT_THRESHOLD,
  buildVerifiedInsetCandidates,
  COARSE_RANGE,
  COARSE_SAMPLE_STEP,
  COARSE_STEP,
  computeRegionResiduals,
  countSsdOffset,
  detectTranslation,
  DIFF_THRESHOLD_SQ,
  FINE_RANGE,
  GLOBAL_SHIFT_CRITICAL_THRESHOLD_PX,
  GLOBAL_SHIFT_ISSUE_THRESHOLD_PX,
  type RegionResidualInput,
  resolveAlignment,
  SCALE_DETECTION_TOLERANCE,
  SCALE_SPARSE_SCENE_TOLERANCE,
  SCALE_MIN_AXIS_LENGTH,
  SCALE_SEARCH_MAX,
  SCALE_SEARCH_MIN,
  shiftPixels,
  type ResolvedAlignment,
  type TranslationCandidate,
} from "./signal/translation.js";

// Comparison Confidence Layer (pre-flight / diagnosis / headline)
export {
  FULL_PAGE_VIEWPORT_HEIGHT_RATIO,
  diagnoseComparison,
  isFullPageAgainstShorterCapture,
  type DiagnosisInput,
} from "./confidence/diagnosis.js";
export {
  formatFrameCandidates,
  rankFrameCandidates,
  type RankedFrame,
} from "./confidence/frame-guidance.js";
export {
  buildComparisonHeadline,
  unionArea,
  DIFF_CLUSTER_REGION_ID_PREFIX,
} from "./confidence/headline.js";
export {
  canonicalizeVerificationContextPayload,
  normalizeVerificationContextPayload,
  type VerificationContext,
  type VerificationContextPayload,
  VerificationContextPayloadSchema,
  VerificationContextSchema,
} from "./verification-context.js";
export { runPreflight, type PreflightInput } from "./confidence/preflight.js";
export {
  buildSystemBarIgnoreRegions,
  getVerifiedSystemBarTopInset,
  type MobileSystemBarPlatform,
} from "./confidence/system-bar-ignore-regions.js";

// View Mode Types
export {
  VIEW_MODE_METADATA,
  VIEW_MODES,
  type ViewMode,
  type ViewModeMetadata,
} from "./view-mode.js";

// Zod Schemas

// Figma URL parser
export {
  buildFigmaFrameUrl,
  extractFileKey,
  extractNodeId,
  normalizeNodeId,
  parseDesignInput,
} from "./figma-url-parser.js";
export {
  AlignmentSchema,
  AnchorCheckReportSchema,
  AnchorCheckResultSchema,
  AnchorCheckStatusSchema,
  AnchorModeSchema,
  AnchorRegionSchema,
  BorderRadiusSchema,
  ChildNodeSummarySchema,
  ClusterCollapseSchema,
  ClusterTelemetrySchema,
  CompareAnimationResultSchema,
  CompareDesignResultSchema,
  ComparisonDiagnosisSchema,
  ComparisonHeadlineSchema,
  CompletionCriteriaSchema,
  CompletionCriterionSchema,
  CritiqueConcernSchema,
  CritiqueNoteSchema,
  CropRegionSchema,
  DesignSourceSchema,
  DesignTokenSchema,
  DiagnosisCauseCodeSchema,
  DiagnosisCauseSchema,
  DiagnosisVerdictSchema,
  DiffBoundingBoxSchema,
  DiffEvidenceSchema,
  DiffIssueKindSchema,
  DiffIssueSchema,
  DiffRegionSchema,
  DiffReportSchema,
  DiffSeveritySchema,
  DiffVerdictSchema,
  DomElementStyleSchema,
  FigmaAuthStateSchema,
  FigmaOAuthTokenResponseSchema,
  FigmaTokenSchema,
  FrameAlignmentSchema,
  FrameComparisonSchema,
  FrameSchema,
  GridSummaryCellSchema,
  GridSummarySchema,
  IgnoreRegionConfigEntrySchema,
  IgnoreRegionConfigFileSchema,
  IgnoreRegionCoordinateContextSchema,
  IgnoreRegionResolutionSchema,
  IgnoreRegionSchema,
  ImageDimensionsSchema,
  ConvergenceCampaignSchema,
  ConvergenceHistorySchema,
  ConvergenceIterationSchema,
  LoopGuardReasonSchema,
  LoopGuardReportSchema,
  NodeAppearanceSchema,
  NodeEffectSchema,
  NodeFillSchema,
  NodeInspectionSchema,
  NodeLayoutSchema,
  NodeStrokeSchema,
  NodeTypographySchema,
  NormalizationReportSchema,
  StructuralAssessmentSchema,
  FigmaExportReportSchema,
  ParsedDesignInputSchema,
  PreflightReportSchema,
  PreflightSeveritySchema,
  PreflightWarningCodeSchema,
  PreflightWarningSchema,
  ProjectPageSchema,
  ProjectSchema,
  RegionScoreSchema,
  ScaleAxisStatusSchema,
  ScrollCaptureReportSchema,
  TemporalVerdictSchema,
  TokenDiffReportSchema,
  TokenMismatchSchema,
  VerdictRouteSchema,
  WeightedAggregateSchema,
} from "./schema.js";
// Types derived from schemas
export {
  computeVerdict,
  effectiveRegionColor,
  effectiveRegionStructure,
  selectScoringRegions,
  UNIMPLEMENTED_LAYOUT_SCORE,
} from "./type.js";
export type {
  Alignment,
  AnchorCheckReport,
  AnchorCheckResult,
  AnchorCheckStatus,
  AnchorMode,
  AnchorRegion,
  BorderRadius,
  ChildNodeSummary,
  ClusterCollapse,
  ClusterTelemetry,
  CompareDesignResult,
  ComparisonDiagnosis,
  ComparisonHeadline,
  CompletionCriteria,
  CompletionCriterion,
  CritiqueNote,
  CropRegion,
  DesignProvider,
  DesignSource,
  DesignToken,
  DiagnosisCause,
  DiagnosisCauseCode,
  DiagnosisVerdict,
  DiffBoundingBox,
  DiffEvidence,
  DiffIssue,
  DiffIssueKind,
  DiffRegion,
  DiffReport,
  DiffSeverity,
  DiffVerdict,
  DomElementStyle,
  FigmaAuthState,
  FigmaOAuthTokenResponse,
  FigmaToken,
  Frame,
  GridSummary,
  GridSummaryCell,
  IgnoreRegion,
  IgnoreRegionConfigEntry,
  IgnoreRegionConfigFile,
  ImageDimensions,
  ConvergenceCampaign,
  ConvergenceHistory,
  ConvergenceIteration,
  LoopGuardReason,
  LoopGuardReport,
  NodeAppearance,
  NodeEffect,
  NodeFill,
  NodeInspection,
  NodeLayout,
  NodeStroke,
  NodeTypography,
  NormalizationReport,
  StructuralAssessment,
  FigmaExportReport,
  ParsedDesignInput,
  PreflightReport,
  PreflightSeverity,
  PreflightWarning,
  PreflightWarningCode,
  Project,
  ProjectPage,
  RegionScore,
  ScaleAxisStatus,
  ScrollCaptureReport,
  TokenDiffReport,
  TokenMismatch,
  VerdictRoute,
  IgnoreRegionCoordinateContext,
  WeightedAggregate,
} from "./type.js";

export { generateMarkdownReport, generateJsonReport } from "./report-generator.js";

export {
  classifyForegroundOccupancyGeometry,
  type ForegroundOccupancyGeometry,
} from "./signal/foreground-occupancy.js";

export { axisContribution, buildVerdict } from "./verify-fix-verdict.js";

export { sanitizeForPublicIssue, type SanitizeResult } from "./public-issue-sanitizer.js";

export {
  ALIGNMENT_PIXEL_THRESHOLD,
  runAnimationCompare,
  type TimedImage,
  type FrameComparison,
  type CompareOneFrame,
  type AnimationCompareInput,
  type AnimationCompareResult,
} from "./animation-comparison.js";
