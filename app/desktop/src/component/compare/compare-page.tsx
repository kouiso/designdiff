import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import {
  Check,
  ImageIcon,
  Layers,
  MessageSquareWarning,
  ScanSearch,
  Target,
  Upload,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { LoadingOverlay, Spinner } from "@/component/ui/spinner";
import { useAutoCompare } from "@/hook/use-auto-compare";
import { getPlatform } from "@/lib/platform";
import { cn } from "@/lib/util";
import { useCompareStore, type ViewMode } from "@/store/compare-store";
import { useProjectListStore } from "@/store/project-list-store";
import { useProjectStore } from "@/store/project-store";

import { CompareCanvas } from "./compare-canvas";
import { CompareInspector } from "./compare-inspector";
import { CompareStatusBar } from "./compare-status-bar";
import { CropRegionSelector } from "./crop-region-selector";
import { IssueReportDialog } from "./issue-report-dialog";
import { issueKey } from "./issue-summary";
import { SideBySideView } from "./side-by-side-view";
import { DesignOnlyIcon, SideBySideIcon, SplitScreenIcon } from "./view-mode-icon";

import type { LucideIcon } from "lucide-react";

interface FlowMode {
  id: ViewMode;
  icon: LucideIcon;
}

// 前の4つはデザインの並び。透過オーバーレイはデザインに無いが、既存の機能なので残す。
const FLOW_VIEW_MODES: FlowMode[] = [
  { id: "side_by_side", icon: SideBySideIcon },
  { id: "split_screen", icon: SplitScreenIcon },
  { id: "pixel_diff", icon: Target },
  { id: "design_only", icon: DesignOnlyIcon },
  { id: "transparent_overlay", icon: Layers },
];

function StepDot({ done, fallback }: { done: boolean; fallback: string }) {
  return (
    <span
      className="inline-flex h-6 w-6 items-center justify-center rounded-full font-bold text-xs"
      style={{
        background: done ? "var(--match-soft)" : "var(--surface-2)",
        color: done ? "var(--match)" : "var(--muted-fg)",
        border: "1px solid var(--border)",
      }}
    >
      {done ? <Check className="h-3.5 w-3.5" /> : fallback}
    </span>
  );
}

function ScreenshotLoader({
  hasScreenshot,
  screenshotPath,
  isLoading,
  onPathChange,
  onLoad,
  onClear,
  compact,
}: {
  compact: boolean;
  hasScreenshot: boolean;
  screenshotPath: string;
  isLoading: boolean;
  onPathChange: (path: string) => void;
  onLoad: () => void;
  onClear: () => void;
}) {
  const { t } = useTranslation();

  if (compact) {
    return (
      <button type="button" className="fd-btn" onClick={onClear}>
        {t("compare.change")}
      </button>
    );
  }

  return (
    <div className="flex min-w-[min(340px,100%)] flex-1 flex-wrap items-center gap-2">
      <StepDot done={hasScreenshot} fallback="2" />
      <span className="whitespace-nowrap font-medium text-sm">{t("compare.screenshotLabel")}</span>
      {hasScreenshot ? (
        <>
          <span
            className="fd-pill"
            style={{ background: "var(--match-soft)", color: "var(--match)" }}
          >
            {t("compare.screenshotLoaded")}
          </span>
          <button type="button" className="fd-btn ghost" onClick={onClear}>
            {t("compare.change")}
          </button>
        </>
      ) : (
        <>
          <input
            type="text"
            placeholder={t("compare.screenshotPlaceholder")}
            value={screenshotPath}
            onChange={(e) => onPathChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onLoad();
            }}
            disabled={isLoading}
            className="min-w-0 flex-1 basis-32 rounded-[var(--radius-sm-token)] px-3 py-2 text-sm outline-none"
            style={{
              background: "var(--surface)",
              color: "var(--fg)",
              border: "1px solid var(--border-strong)",
            }}
          />
          <button
            type="button"
            className="fd-icon-btn"
            onClick={onLoad}
            disabled={!screenshotPath.trim() || isLoading}
            aria-label={t("compare.screenshotLabel")}
            style={{
              background: "var(--cobalt)",
              color: "var(--cobalt-fg)",
              opacity: !screenshotPath.trim() || isLoading ? 0.55 : 1,
            }}
          >
            {isLoading ? (
              <Spinner size="sm" label={t("common.loading")} />
            ) : (
              <Upload className="h-4 w-4" />
            )}
          </button>
        </>
      )}
    </div>
  );
}

function CompareActions({
  floating,
  hasResult,
  hasDesign,
  hasScreenshot,
  canCompare,
  screenshotPath,
  isLoadingScreenshot,
  onPathChange,
  onLoad,
  onClear,
  isCropOpen,
  onToggleCrop,
  onReportIssue,
}: {
  floating: boolean;
  hasResult: boolean;
  hasDesign: boolean;
  hasScreenshot: boolean;
  canCompare: boolean;
  screenshotPath: string;
  isLoadingScreenshot: boolean;
  onPathChange: (path: string) => void;
  onLoad: () => void;
  onClear: () => void;
  isCropOpen: boolean;
  onToggleCrop: () => void;
  onReportIssue: () => void;
}) {
  const { t } = useTranslation();
  const viewMode = useCompareStore((s) => s.viewMode);
  const overlayOpacity = useCompareStore((s) => s.overlayOpacity);
  const setOverlayOpacity = useCompareStore((s) => s.setOverlayOpacity);
  const cropRegion = useCompareStore((s) => s.cropRegion);
  const isComparing = useCompareStore((s) => s.isComparing);
  const runComparison = useCompareStore((s) => s.runComparison);

  return (
    <div
      className={
        floating
          ? // 浮かせるのは広い窓だけ。狭い窓では列が折り返して右上のリセットや画像を覆う。
            // 浮かせる時も、右上のリセットの幅は空けておく。
            "flex shrink-0 flex-wrap items-center gap-2 border-[var(--border)] border-b bg-[var(--surface)] px-4 py-2 xl:absolute xl:top-2 xl:left-2 xl:z-10 xl:max-w-[calc(100%-7rem)] xl:border-b-0 xl:bg-transparent xl:p-0"
          : "flex shrink-0 flex-wrap items-center gap-3 border-[var(--border)] border-b bg-[var(--surface)] px-4 py-2.5"
      }
      data-testid="compare-actions"
    >
      {!hasResult && (
        <div className="min-w-[min(220px,100%)] flex-1">
          <div className="flex items-center gap-2">
            <span className="fd-chip">{t("home.stepLabel", { n: 3 })}</span>
            <span className="fd-chip">{t("compare.pageTitle")}</span>
          </div>
          <p className="mt-1 text-sm" style={{ color: "var(--muted-fg)" }}>
            {t("compare.pageDescription")}
          </p>
        </div>
      )}

      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-3">
        {!floating && (
          <div className="flex items-center gap-2">
            <StepDot done={hasDesign} fallback="1" />
            <span className="whitespace-nowrap font-medium text-sm">
              {t("compare.designLabel")}
            </span>
            {hasDesign && (
              <span
                className="fd-pill"
                style={{ background: "var(--match-soft)", color: "var(--match)" }}
              >
                {t("compare.designLoaded")}
              </span>
            )}
          </div>
        )}
        <ScreenshotLoader
          compact={floating}
          hasScreenshot={hasScreenshot}
          screenshotPath={screenshotPath}
          isLoading={isLoadingScreenshot}
          onPathChange={onPathChange}
          onLoad={onLoad}
          onClear={onClear}
        />
        {(viewMode === "transparent_overlay" || viewMode === "draggable_overlay") && (
          <label className="flex items-center gap-2 text-xs" style={{ color: "var(--muted-fg)" }}>
            {t("compare.opacity")}
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={overlayOpacity}
              onChange={(e) => setOverlayOpacity(Number(e.target.value))}
              style={{ accentColor: "var(--cobalt)" }}
            />
            <span className="mono w-10 text-right" style={{ color: "var(--fg)" }}>
              {Math.round(overlayOpacity * 100)}%
            </span>
          </label>
        )}
        <button
          type="button"
          className="fd-chip"
          onClick={onToggleCrop}
          aria-expanded={isCropOpen}
          aria-label={t("crop.toggle")}
        >
          <ScanSearch className="h-3.5 w-3.5" />
          {cropRegion
            ? `x:${cropRegion.x} y:${cropRegion.y} w:${cropRegion.width} h:${cropRegion.height}`
            : t("crop.selectRegion")}
        </button>
        <button type="button" className="fd-btn" onClick={onReportIssue}>
          <MessageSquareWarning className="h-4 w-4" />
          {t("issueReport.open")}
        </button>
        <button
          type="button"
          className="fd-btn primary"
          onClick={runComparison}
          disabled={!canCompare}
        >
          {isComparing ? t("compare.running") : t("compare.run")}
        </button>
      </div>
    </div>
  );
}

function EmptyCanvasState() {
  const { t } = useTranslation();

  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 text-center">
      <div
        className="flex h-20 w-20 items-center justify-center rounded-[var(--radius-token)]"
        style={{ background: "var(--surface-2)", color: "var(--faint-fg)" }}
      >
        <ImageIcon className="h-10 w-10" />
      </div>
      <div className="max-w-md space-y-1">
        <p className="font-semibold" style={{ color: "var(--fg)" }}>
          {t("compare.emptyTitle")}
        </p>
        <p className="text-sm" style={{ color: "var(--muted-fg)" }}>
          {t("compare.emptyDescription")}
        </p>
      </div>
    </div>
  );
}
interface ComparePageProps {
  /** ページタブの帯を描く。右端に表示モードの切り替えを置いてもらう。 */
  renderPageTabs?: (trailing: ReactNode) => ReactNode;
}

const renderTrailingOnly = (trailing: ReactNode) => (
  <div
    className="flex h-[38px] shrink-0 items-center justify-end px-2"
    style={{ background: "var(--surface)", borderBottom: "1px solid var(--border)" }}
  >
    {trailing}
  </div>
);

export function ComparePage({ renderPageTabs = renderTrailingOnly }: ComparePageProps) {
  const { t } = useTranslation();
  const [screenshotPath, setScreenshotPath] = useState("");
  const [isLoadingScreenshot, setIsLoadingScreenshot] = useState(false);
  const [isIssueReportOpen, setIsIssueReportOpen] = useState(false);
  const [isCropOpen, setIsCropOpen] = useState(false);
  // 前の比較で選んだ枠を、次の結果へ持ち越さない。
  const [picked, setPicked] = useState<{ comparisonId: string; key: string } | null>(null);
  const [canvasPick, setCanvasPick] = useState<{ key: string } | null>(null);
  const frameImage = useProjectStore((s) => s.frameImage);
  const selectedFrame = useProjectStore((s) => s.selectedFrame);
  const currentFileKey = useProjectStore((s) => s.currentFileKey);
  const currentProjectId = useProjectListStore((s) => s.currentProject?.id ?? null);
  const designImage = useCompareStore((s) => s.designImage);
  const screenshotImage = useCompareStore((s) => s.screenshotImage);
  const compareResult = useCompareStore((s) => s.compareResult);
  const viewMode = useCompareStore((s) => s.viewMode);
  const isComparing = useCompareStore((s) => s.isComparing);
  const isLoadingFixTarget = useCompareStore((s) => s.isLoadingFixTarget);
  const error = useCompareStore((s) => s.error);
  const setDesignImage = useCompareStore((s) => s.setDesignImage);
  const setScreenshotImage = useCompareStore((s) => s.setScreenshotImage);
  const setViewMode = useCompareStore((s) => s.setViewMode);
  const setError = useCompareStore((s) => s.setError);
  const runComparison = useCompareStore((s) => s.runComparison);
  const clearComparison = useCompareStore((s) => s.clearComparison);

  useAutoCompare(currentProjectId, selectedFrame?.name ?? null);

  useEffect(() => {
    if (frameImage && !designImage) {
      setDesignImage(frameImage);
    }
  }, [frameImage, designImage, setDesignImage]);

  const handleLoadScreenshot = async () => {
    const trimmed = screenshotPath.trim();
    if (!trimmed) return;

    const isCurrent = useCompareStore.getState().beginScreenshotLoad();
    setIsLoadingScreenshot(true);
    try {
      const platform = await getPlatform();
      const isUrl = /^https?:\/\//i.test(trimmed);
      let base64: string;

      if (isUrl) {
        const frame = useProjectStore.getState().selectedFrame;
        const width = frame ? Math.round(frame.width) : 1440;
        const height = frame ? Math.round(frame.height) : 900;
        base64 = await platform.file.captureUrlScreenshot(trimmed, width, height);
      } else {
        base64 = await platform.file.readLocalImage(trimmed);
      }

      if (!isCurrent()) return;
      setScreenshotImage(`data:image/png;base64,${base64}`);
      setViewMode("side_by_side");
    } catch (e) {
      if (!isCurrent()) return;
      setError(`${t("compare.loadFailed")}: ${String(e)}`);
    } finally {
      setIsLoadingScreenshot(false);
    }
  };

  const handleClearScreenshot = () => {
    setScreenshotImage(null);
    clearComparison();
    setScreenshotPath("");
  };

  const comparisonId = compareResult?.comparisonId ?? null;
  const activeKey = picked?.comparisonId === comparisonId ? picked.key : issueKey(0);
  const selectRegion = (key: string) => {
    if (comparisonId) setPicked({ comparisonId, key });
  };
  const selectFromCanvas = (key: string) => {
    selectRegion(key);
    setCanvasPick({ key });
  };

  const hasDesign = !!designImage;
  const hasScreenshot = !!screenshotImage;
  const hasBothImages = hasDesign && hasScreenshot;
  const canCompare = hasBothImages && !isComparing && !isLoadingFixTarget;
  const issueReportScopeKey = JSON.stringify([
    currentProjectId,
    currentFileKey,
    selectedFrame?.id ?? null,
  ]);

  const viewModeGroup = (
    <div className="flex items-center gap-[3px]" data-testid="view-mode-group">
      {FLOW_VIEW_MODES.map((mode) => {
        const Icon = mode.icon;
        const isActive = viewMode === mode.id;
        const descriptionId = `view-mode-desc-${mode.id}`;
        return (
          <button
            key={mode.id}
            type="button"
            className={cn("fd-icon-btn", isActive && "primary")}
            onClick={() => setViewMode(mode.id)}
            title={`${t(`viewMode.${mode.id}`)} - ${t(`viewMode.desc_${mode.id}`)}`}
            aria-label={t(`viewMode.${mode.id}`)}
            aria-describedby={descriptionId}
            aria-pressed={isActive}
            style={
              isActive
                ? {
                    width: 30,
                    height: 30,
                    background: "var(--cobalt-soft)",
                    color: "var(--cobalt)",
                  }
                : { width: 30, height: 30 }
            }
          >
            <Icon className="h-[15px] w-[15px]" aria-hidden="true" />
            <span id={descriptionId} className="sr-only">
              {t(`viewMode.desc_${mode.id}`)}
            </span>
          </button>
        );
      })}
    </div>
  );

  // 結果があるときは操作を畳み、広い窓ではキャンバスの上に浮かせて比較の面を広く使う。
  const isToolbarFloating = !!compareResult;
  const actionBar = (
    <CompareActions
      floating={isToolbarFloating}
      hasResult={!!compareResult}
      hasDesign={hasDesign}
      hasScreenshot={hasScreenshot}
      canCompare={canCompare}
      screenshotPath={screenshotPath}
      isLoadingScreenshot={isLoadingScreenshot}
      onPathChange={setScreenshotPath}
      onLoad={handleLoadScreenshot}
      onClear={handleClearScreenshot}
      isCropOpen={isCropOpen}
      onToggleCrop={() => setIsCropOpen((open) => !open)}
      onReportIssue={() => setIsIssueReportOpen(true)}
    />
  );

  return (
    <div className="flex h-full flex-col" style={{ background: "var(--bg)", color: "var(--fg)" }}>
      {isComparing && <LoadingOverlay message={t("compare.comparing")} />}

      <div className="grid min-h-0 flex-1 md:grid-cols-[minmax(0,1fr)_240px] lg:grid-cols-[minmax(0,1fr)_280px] xl:grid-cols-[minmax(0,1fr)_300px]">
        <section
          data-testid="compare-column"
          className="flex min-h-0 min-w-0 flex-col overflow-hidden"
          style={{ background: "var(--surface)" }}
        >
          {renderPageTabs(viewModeGroup)}
          {/* 低い窓では中身が入りきらん。タブは残して、この下だけを縦に流す。 */}
          <div className="scroll flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden">
            {error && (
              <div
                className="mx-4 my-2 rounded-[var(--radius-sm-token)] px-3 py-2 text-sm"
                style={{ background: "var(--diff-soft)", color: "var(--diff)" }}
              >
                {t(error)}
              </div>
            )}

            <div className="relative flex flex-1 flex-col">
              {actionBar}
              {/* 画像の寸法が面の高さに響くと、範囲指定の欄が画面の外へ押し出される。
                  中身は絶対配置にして、面の高さを窓の残りと下限だけで決める。 */}
              <div
                className={cn(
                  "fd-dot-grid relative min-h-[120px] flex-1",
                  // 操作が面の上に浮く幅では、列の下にも画像が見える高さを残す。
                  isToolbarFloating && "xl:min-h-[240px]",
                )}
              >
                <div className="absolute inset-0">
                  {!hasDesign && !hasScreenshot ? (
                    <EmptyCanvasState />
                  ) : viewMode === "side_by_side" ? (
                    <SideBySideView activeKey={activeKey} onSelect={selectFromCanvas} />
                  ) : (
                    <CompareCanvas activeKey={activeKey} onSelect={selectFromCanvas} />
                  )}
                </div>
              </div>
            </div>

            {isCropOpen && (hasDesign || hasScreenshot) ? (
              <div className="shrink-0 px-4 py-3" style={{ borderTop: "1px solid var(--border)" }}>
                <CropRegionSelector />
              </div>
            ) : null}

            {compareResult ? <CompareStatusBar compareResult={compareResult} /> : null}
          </div>
        </section>

        <CompareInspector
          compareResult={compareResult}
          isComparing={isComparing}
          canCompare={canCompare}
          onRecompare={runComparison}
          currentFileKey={currentFileKey}
          projectId={currentProjectId}
          selectedFrame={selectedFrame}
          activeKey={activeKey}
          onSelect={selectRegion}
          canvasPick={canvasPick}
        />
      </div>
      <IssueReportDialog
        key={issueReportScopeKey}
        open={isIssueReportOpen}
        scopeKey={issueReportScopeKey}
        onOpenChange={setIsIssueReportOpen}
      />
    </div>
  );
}
