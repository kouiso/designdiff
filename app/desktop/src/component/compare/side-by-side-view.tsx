import { type CSSProperties, useEffect, useState } from "react";

import { useTranslation } from "react-i18next";

import { Button } from "@/component/ui/button";
import { useCanvasZoomPan } from "@/hook/use-canvas-zoom-pan";
import { cn } from "@/lib/util";
import { useCompareStore } from "@/store/compare-store";

import { RegionBoxLayer } from "./region-boxes";
import { type ImagePlacement, placeSides } from "./side-by-side-placement";

const SIDE_GAP = 22;
const CANVAS_PADDING = 30;
// 上下は、キャンバスの上に浮く操作の列に画像が重ならない幅を空ける。
const CANVAS_PADDING_Y = 52;
// 余白より狭い表示域でも、倍率が 0 や負にならないようにする。
const MIN_FIT = 0.05;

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
        className="absolute top-2.5 left-2.5 px-[9px] py-[3px] font-extrabold text-[11px] leading-[normal] tracking-[0.02em]"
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

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full overflow-clip"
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
              {compareResult && (
                <RegionBoxLayer result={compareResult} activeKey={activeKey} onSelect={onSelect} />
              )}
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
