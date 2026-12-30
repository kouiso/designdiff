import { type CSSProperties, useEffect, useState } from "react";

import { useTranslation } from "react-i18next";

import { Button } from "@/component/ui/button";
import { useCanvasZoomPan } from "@/hook/use-canvas-zoom-pan";
import { cn } from "@/lib/util";
import type { DesktopCompareResult } from "@/service/image-compare";
import { useCompareStore } from "@/store/compare-store";

import {
  issueKey,
  listMatchedRegions,
  matchKey,
  resolveIssueName,
  resolveRegionName,
} from "./issue-summary";
import { formatIssueValue } from "./issue-value-format";
import { type ImagePlacement, placeSides } from "./side-by-side-placement";

const SIDE_GAP = 22;
const CANVAS_PADDING = 30;
// 上下は、キャンバスの上に浮く操作の列に画像が重ならない幅を空ける。
const CANVAS_PADDING_Y = 52;
// 余白より狭い表示域でも、倍率が 0 や負にならないようにする。
const MIN_FIT = 0.05;

type Tone = "diff" | "warn" | "match";

const TONE_STYLE: Record<Tone, { color: string; soft: string }> = {
  diff: { color: "var(--diff)", soft: "var(--diff-soft)" },
  warn: { color: "var(--warn)", soft: "var(--warn-soft)" },
  match: { color: "var(--match)", soft: "var(--match-soft)" },
};

interface RegionBox {
  key: string;
  name: string;
  value: string;
  tone: Tone;
  bbox: { x: number; y: number; w: number; h: number };
}

function listRegionBoxes(result: DesktopCompareResult): RegionBox[] {
  const report = result.diffReport;
  if (!report) return [];
  const issues: RegionBox[] = report.issues.map((issue, index) => ({
    key: issueKey(index),
    name: resolveIssueName(issue, result.diffRegions),
    value: formatIssueValue(issue.evidence.value),
    tone: issue.severity === "critical" ? "diff" : "warn",
    bbox: issue.bbox,
  }));
  const matched: RegionBox[] = listMatchedRegions(report).map((region) => ({
    key: matchKey(region.regionId),
    name: resolveRegionName(region, result.diffRegions),
    value: "OK",
    tone: "match",
    bbox: region.bbox,
  }));
  return [...issues, ...matched];
}

const percent = (value: number, total: number): string => `${(value / total) * 100}%`;

function BoxButton({
  box,
  canvas,
  active,
  onSelect,
}: {
  box: RegionBox;
  canvas: { width: number; height: number };
  active: boolean;
  onSelect: (key: string) => void;
}) {
  const tone = TONE_STYLE[box.tone];
  return (
    <button
      type="button"
      data-testid="region-box"
      data-tone={box.tone}
      aria-label={box.name}
      aria-pressed={active}
      onClick={() => onSelect(box.key)}
      className="absolute p-0"
      style={{
        left: percent(box.bbox.x, canvas.width),
        top: percent(box.bbox.y, canvas.height),
        width: percent(box.bbox.w, canvas.width),
        height: percent(box.bbox.h, canvas.height),
        border: `2px solid ${tone.color}`,
        borderRadius: 7,
        background: tone.soft,
        boxShadow: active ? `0 0 0 4px ${tone.soft}` : "none",
      }}
    >
      {active && (
        <span
          aria-hidden="true"
          className="absolute -top-2 -left-0.5 -translate-y-full whitespace-nowrap px-1.5 py-0.5 font-extrabold text-[10px]"
          style={{ background: tone.color, color: "#fff", borderRadius: 5 }}
        >
          {box.value}
        </span>
      )}
    </button>
  );
}

interface NaturalSize {
  src: string;
  width: number;
  height: number;
}

function Side({
  label,
  labelStyle,
  src,
  placement,
  frame,
  onNaturalSize,
  children,
}: {
  label: string;
  labelStyle: CSSProperties;
  src: string;
  placement: ImagePlacement | null;
  frame: { width: number; height: number } | null;
  onNaturalSize: (size: NaturalSize) => void;
  children?: React.ReactNode;
}) {
  return (
    <figure
      className="relative m-0 shrink-0"
      style={frame ? { width: frame.width, height: frame.height } : undefined}
    >
      <div className="absolute inset-0 overflow-hidden">
        <img
          src={src}
          alt={label}
          draggable={false}
          // 寸法が分かるまでは素の大きさで流し込み、分かったら枠の中の位置へ置く。
          className={cn("max-w-none select-none", placement && "absolute")}
          style={placement ?? undefined}
          onLoad={(e) =>
            onNaturalSize({
              src,
              width: e.currentTarget.naturalWidth,
              height: e.currentTarget.naturalHeight,
            })
          }
        />
      </div>
      <figcaption
        className="absolute top-2.5 left-2.5 px-2.5 py-0.5 font-extrabold text-[11px]"
        style={{ borderRadius: 6, color: "#fff", ...labelStyle }}
      >
        {label}
      </figcaption>
      {children}
    </figure>
  );
}

/** 比較の結果が無いときは、画像を元の寸法のまま置く。 */
function placeNatural(size: NaturalSize | null) {
  if (!size) return { frame: null, placement: null };
  const { width, height } = size;
  return { frame: { width, height }, placement: { left: 0, top: 0, width, height } };
}

export function SideBySideView({
  activeKey,
  onSelect,
}: {
  activeKey: string | null;
  onSelect: (key: string) => void;
}) {
  const { t } = useTranslation();
  const designImage = useCompareStore((s) => s.designImage);
  const screenshotImage = useCompareStore((s) => s.screenshotImage);
  const compareResult = useCompareStore((s) => s.compareResult);
  const [designSize, setDesignSize] = useState<NaturalSize | null>(null);
  const [shotSize, setShotSize] = useState<NaturalSize | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const { scale, offset, containerRef, transformStyle, resetZoom } = useCanvasZoomPan();

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setViewport(entry.contentRect);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [containerRef]);

  const placed = compareResult ? placeSides(compareResult.comparisonGeometry) : null;
  const design = placed
    ? { frame: placed.canvas, placement: placed.design }
    : placeNatural(designSize?.src === designImage ? designSize : null);
  const shot = placed
    ? { frame: placed.canvas, placement: placed.screenshot }
    : placeNatural(shotSize?.src === screenshotImage ? shotSize : null);

  // 大きい画面の画像は、両方が一度に見える大きさまで縮める。拡大はしない。
  const contentWidth = (design.frame?.width ?? 0) + (shot.frame?.width ?? 0) + SIDE_GAP;
  const contentHeight = Math.max(design.frame?.height ?? 0, shot.frame?.height ?? 0);
  const fit =
    viewport.width > 0 && contentHeight > 0
      ? Math.max(
          MIN_FIT,
          Math.min(
            1,
            (viewport.width - CANVAS_PADDING * 2) / contentWidth,
            (viewport.height - CANVAS_PADDING_Y * 2) / contentHeight,
          ),
        )
      : 1;

  // 等倍でそのまま置けている間は、倍率と戻すボタンを出さない。
  const isAdjusted = scale !== 1 || offset.x !== 0 || offset.y !== 0 || fit < 1;

  const boxes = compareResult ? listRegionBoxes(compareResult) : [];
  // 一致した領域は画面全体を埋めることがあるので、選んだものだけ枠を出す。
  const shownBoxes = boxes.filter((box) => box.tone !== "match" || box.key === activeKey);

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full overflow-hidden"
      data-testid="side-by-side-view"
    >
      <div className="absolute inset-0" style={transformStyle}>
        <div
          className="flex h-full w-full items-center justify-center"
          style={{ gap: SIDE_GAP * fit }}
        >
          {designImage && (
            <Side
              label={t("sideView.design")}
              labelStyle={{ background: "var(--cobalt)" }}
              src={designImage}
              placement={design.placement && scalePlacement(design.placement, fit)}
              frame={design.frame && scaleSize(design.frame, fit)}
              onNaturalSize={setDesignSize}
            />
          )}
          {screenshotImage && (
            <Side
              label={t("sideView.build")}
              labelStyle={{ background: "#444b5a" }}
              src={screenshotImage}
              placement={shot.placement && scalePlacement(shot.placement, fit)}
              frame={shot.frame && scaleSize(shot.frame, fit)}
              onNaturalSize={setShotSize}
            >
              {placed &&
                shownBoxes.map((box) => (
                  <BoxButton
                    key={box.key}
                    box={box}
                    canvas={placed.canvas}
                    active={box.key === activeKey}
                    onSelect={onSelect}
                  />
                ))}
            </Side>
          )}
        </div>
      </div>
      {isAdjusted && (
        <>
          <div className="absolute right-2 bottom-2 rounded-md bg-card/90 px-2 py-1 text-muted-foreground text-xs shadow-sm backdrop-blur-sm">
            {Math.round(scale * fit * 100)}%
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="absolute top-2 right-2 bg-card/90 text-muted-foreground text-xs shadow-sm backdrop-blur-sm hover:bg-card"
            onClick={resetZoom}
          >
            {t("canvas.reset")}
          </Button>
        </>
      )}
    </div>
  );
}

const scaleSize = (size: { width: number; height: number }, factor: number) => ({
  width: size.width * factor,
  height: size.height * factor,
});

const scalePlacement = (placement: ImagePlacement, factor: number): ImagePlacement => ({
  left: placement.left * factor,
  top: placement.top * factor,
  ...scaleSize(placement, factor),
});
