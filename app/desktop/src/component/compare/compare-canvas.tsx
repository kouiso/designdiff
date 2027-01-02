import { useEffect, useRef, useState } from "react";

import { Move } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/component/ui/button";
import { useCanvasZoomPan } from "@/hook/use-canvas-zoom-pan";
import { cn } from "@/lib/util";
import type { DesktopCompareResult } from "@/service/image-compare";
import { useCompareStore, type ViewMode } from "@/store/compare-store";

import { IMAGE_TAG_CLASS, IMAGE_TAG_STYLE } from "./image-tag";
import { ActiveRegionTag, RegionBoxLayer } from "./region-boxes";
import { placeSides } from "./side-by-side-placement";

// --- Drawing functions per view mode ---

function drawDesignOnly(ctx: CanvasRenderingContext2D, design: HTMLImageElement | null) {
  if (design) ctx.drawImage(design, 0, 0);
}

function drawImplementation(ctx: CanvasRenderingContext2D, screenshot: HTMLImageElement | null) {
  if (screenshot) ctx.drawImage(screenshot, 0, 0);
}

function drawTransparentOverlay(
  ctx: CanvasRenderingContext2D,
  design: HTMLImageElement | null,
  screenshot: HTMLImageElement | null,
  opacity: number,
) {
  if (screenshot) ctx.drawImage(screenshot, 0, 0);
  if (design) {
    ctx.globalAlpha = opacity;
    ctx.drawImage(design, 0, 0);
    ctx.globalAlpha = 1.0;
  }
}

function drawSplitScreen(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  design: HTMLImageElement | null,
  screenshot: HTMLImageElement | null,
  splitPosition: number,
) {
  const splitX = canvas.width * splitPosition;
  if (design) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, splitX, canvas.height);
    ctx.clip();
    ctx.drawImage(design, 0, 0);
    ctx.restore();
  }
  if (screenshot) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(splitX, 0, canvas.width - splitX, canvas.height);
    ctx.clip();
    ctx.drawImage(screenshot, 0, 0);
    ctx.restore();
  }
}

function drawBlendedDiff(
  ctx: CanvasRenderingContext2D,
  design: HTMLImageElement | null,
  screenshot: HTMLImageElement | null,
) {
  if (design && screenshot) {
    ctx.globalAlpha = 0.5;
    ctx.drawImage(design, 0, 0);
    ctx.globalCompositeOperation = "difference";
    ctx.drawImage(screenshot, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1.0;
  }
}

function drawDraggableOverlay(
  ctx: CanvasRenderingContext2D,
  design: HTMLImageElement | null,
  screenshot: HTMLImageElement | null,
  opacity: number,
  offset: { x: number; y: number },
) {
  if (screenshot) ctx.drawImage(screenshot, 0, 0);
  if (design) {
    ctx.globalAlpha = opacity;
    ctx.drawImage(design, offset.x, offset.y);
    ctx.globalAlpha = 1.0;
  }
}

// pixelmatch は違いの無い画素を灰色で描く。赤と黄の画素だけを残して下地の上に重ねる。
function extractDiffPixels(diffImg: HTMLImageElement): HTMLCanvasElement | null {
  const layer = document.createElement("canvas");
  layer.width = diffImg.width;
  layer.height = diffImg.height;
  const layerCtx = layer.getContext("2d");
  if (!layerCtx) return null;
  layerCtx.drawImage(diffImg, 0, 0);
  const pixels = layerCtx.getImageData(0, 0, layer.width, layer.height);
  const { data } = pixels;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] === data[i + 1] && data[i + 1] === data[i + 2]) data[i + 3] = 0;
  }
  layerCtx.putImageData(pixels, 0, 0);
  return layer;
}

// ctx.filter は Safari の標準の設定で効かないので、CSS の grayscale(1) brightness(0.62) と同じ計算を画素に当てる。
function dimToGray(ctx: CanvasRenderingContext2D, width: number, height: number) {
  const pixels = ctx.getImageData(0, 0, width, height);
  const { data } = pixels;
  for (let i = 0; i < data.length; i += 4) {
    const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    const gray = Math.round(luma * 0.62);
    data[i] = gray;
    data[i + 1] = gray;
    data[i + 2] = gray;
  }
  ctx.putImageData(pixels, 0, 0);
}

async function drawPixelDiff({
  canvas,
  ctx,
  screenshot,
  diffBase64,
  geometry,
  isStale,
}: Pick<DrawParams, "canvas" | "ctx" | "screenshot" | "diffBase64" | "geometry" | "isStale">) {
  if (!diffBase64 || !geometry) {
    if (screenshot) ctx.drawImage(screenshot, 0, 0);
    return;
  }
  const diffImg = await loadImage(`data:image/png;base64,${diffBase64}`);
  // 読み込みの間に表示が切り替わると、寸法の入れ直しで新しい表示が消える。
  if (isStale()) return;
  // 差分画像と課題の枠は比較キャンバスの座標なので、デザインの寸法ではなくそちらに合わせる。
  canvas.width = diffImg.width;
  canvas.height = diffImg.height;
  if (screenshot) {
    const { left, top, width, height } = placeSides(geometry).screenshot;
    ctx.drawImage(screenshot, left, top, width, height);
    dimToGray(ctx, canvas.width, canvas.height);
  }
  const markers = extractDiffPixels(diffImg);
  if (markers) ctx.drawImage(markers, 0, 0);
}

interface DrawParams {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  viewMode: ViewMode;
  design: HTMLImageElement | null;
  screenshot: HTMLImageElement | null;
  overlayOpacity: number;
  splitPosition: number;
  dragOffset: { x: number; y: number };
  diffBase64: string | undefined;
  geometry: DesktopCompareResult["comparisonGeometry"] | undefined;
  /** この描画より後に別の描画が始まったか。 */
  isStale: () => boolean;
}

async function drawByViewMode(params: DrawParams) {
  const { canvas, ctx, design, screenshot } = params;
  const img = design || screenshot;
  if (!img) return;

  canvas.width = img.width;
  canvas.height = img.height;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  switch (params.viewMode) {
    case "design_only":
      drawDesignOnly(ctx, design);
      break;
    case "implementation":
      drawImplementation(ctx, screenshot);
      break;
    case "transparent_overlay":
      drawTransparentOverlay(ctx, design, screenshot, params.overlayOpacity);
      break;
    case "split_screen":
      drawSplitScreen(ctx, canvas, design, screenshot, params.splitPosition);
      break;
    case "blended_diff":
      drawBlendedDiff(ctx, design, screenshot);
      break;
    case "draggable_overlay":
      drawDraggableOverlay(ctx, design, screenshot, params.overlayOpacity, params.dragOffset);
      break;
    case "pixel_diff":
      await drawPixelDiff(params);
      break;
  }
}

// 表示している面がどちらの画像かを、画像の上の札で示す。位置の指定が無い表示モードには出さない。
function CanvasTags({
  viewMode,
  splitPosition,
  hasDesign,
  hasScreenshot,
  hasDiff,
}: {
  viewMode: ViewMode;
  splitPosition: number;
  hasDesign: boolean;
  hasScreenshot: boolean;
  hasDiff: boolean;
}) {
  const { t } = useTranslation();
  // 札は実際に描いた画像に合わせる。差分画像が無い間の差分表示は、実装の絵を代わりに描く。
  const design = hasDesign ? { label: t("sideView.design"), background: "var(--cobalt)" } : null;
  const build = hasScreenshot ? { label: t("sideView.build"), background: "#444b5a" } : null;
  const diff = hasDiff ? { label: t("sideView.diff"), background: "var(--diff)" } : build;
  const leftTags: Partial<Record<ViewMode, typeof design>> = {
    design_only: design,
    implementation: build,
    split_screen: design,
    pixel_diff: diff,
  };
  const left = leftTags[viewMode];

  return (
    <>
      {left && <CanvasTag {...left} side="left" />}
      {viewMode === "split_screen" && (
        <>
          {build && <CanvasTag {...build} side="right" />}
          {/* canvas に描くとテーマの切り替えで色が追従しないので、要素で重ねる。 */}
          <span
            aria-hidden="true"
            data-testid="split-line"
            className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2"
            style={{ left: `${splitPosition * 100}%`, background: "var(--cobalt)" }}
          />
          <span
            aria-hidden="true"
            data-testid="split-handle"
            className="pointer-events-none absolute top-1/2 flex h-[30px] w-[30px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full"
            style={{
              left: `${splitPosition * 100}%`,
              background: "var(--cobalt)",
              color: "var(--cobalt-fg)",
              boxShadow: "0 4px 12px rgba(0,0,0,.3)",
            }}
          >
            <Move size={15} />
          </span>
        </>
      )}
    </>
  );
}

function CanvasTag({
  label,
  background,
  side,
}: {
  label: string;
  background: string;
  side: "left" | "right";
}) {
  return (
    <span
      data-testid="canvas-tag"
      className={cn(
        "pointer-events-none",
        IMAGE_TAG_CLASS,
        side === "left" ? "left-2.5" : "right-2.5",
      )}
      style={{ ...IMAGE_TAG_STYLE, background }}
    >
      {label}
    </span>
  );
}

interface SplitFrame {
  width: number;
  height: number;
  shotWidth: number;
  shotHeight: number;
}

/** 分割表示の実装側 (分割線の右) にだけ、比較で出た領域の枠を重ねる。 */
function SplitRegions({
  result,
  frame,
  splitPosition,
  activeKey,
  onSelect,
}: {
  result: DesktopCompareResult;
  frame: SplitFrame;
  splitPosition: number;
  activeKey: string | null;
  onSelect: (key: string) => void;
}) {
  // 分割表示は実装の画像を素の大きさで置く。比較キャンバスがその上のどこに当たるかを求める。
  const geometry = result.comparisonGeometry;
  const { screenshot } = placeSides(geometry);
  const scaleX = frame.shotWidth / screenshot.width;
  const scaleY = frame.shotHeight / screenshot.height;
  const percent = (value: number, total: number): string => `${(value / total) * 100}%`;
  // 分割線の右で、実装の画像とキャンバスの両方に収まる所だけが見える。
  const shownWidth = Math.min(frame.width, frame.shotWidth);
  const shownHeight = Math.min(frame.height, frame.shotHeight);
  const visibleArea = {
    left: (splitPosition * frame.width) / scaleX + screenshot.left,
    top: screenshot.top,
    right: shownWidth / scaleX + screenshot.left,
    bottom: shownHeight / scaleY + screenshot.top,
  };
  // 比較キャンバス全体が、表示している canvas のどこに当たるか。
  const layerStyle = {
    left: percent((0 - screenshot.left) * scaleX, frame.width),
    top: percent((0 - screenshot.top) * scaleY, frame.height),
    width: percent(geometry.canvas_width * scaleX, frame.width),
    height: percent(geometry.canvas_height * scaleY, frame.height),
    right: "auto",
    bottom: "auto",
  };
  const clipRight = percent(frame.width - shownWidth, frame.width);
  const clipBottom = percent(frame.height - shownHeight, frame.height);

  return (
    <>
      {/* 実装の画像がキャンバスより大きい時も小さい時も、枠は見えている画像の端で切る。 */}
      <div
        data-testid="split-regions"
        data-visible-from={splitPosition}
        className="pointer-events-none absolute inset-0"
        style={{ clipPath: `inset(0% ${clipRight} ${clipBottom} ${splitPosition * 100}%)` }}
      >
        <RegionBoxLayer
          result={result}
          activeKey={activeKey}
          onSelect={onSelect}
          visibleArea={visibleArea}
          showTag={false}
          style={layerStyle}
        />
      </div>
      <ActiveRegionTag
        result={result}
        activeKey={activeKey}
        visibleArea={visibleArea}
        style={layerStyle}
      />
    </>
  );
}

// 押す操作の手ぶれで分割線が飛んだり、枠を選べなくなったりしないための遊び (px)。
const DRAG_TOLERANCE = 3;

// --- Main component ---

export function CompareCanvas({
  activeKey = null,
  onSelect,
}: {
  activeKey?: string | null;
  /** 渡すと、分割表示の実装側に押せる枠を出す。 */
  onSelect?: (key: string) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [splitPosition, setSplitPosition] = useState(0.52);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [isDraggingMode, setIsDraggingMode] = useState(false);
  const [splitFrame, setSplitFrame] = useState<SplitFrame | null>(null);
  const [isDiffDrawn, setIsDiffDrawn] = useState(false);
  // 枠の上から線を引いた時の click は、選択にしない。
  const draggedRef = useRef(false);
  const pressedAtRef = useRef({ x: 0, y: 0 });

  // Cache loaded images to avoid re-decoding on every opacity/split change
  const imageCacheRef = useRef<{
    designSrc: string | null;
    screenshotSrc: string | null;
    design: HTMLImageElement | null;
    screenshot: HTMLImageElement | null;
  }>({ designSrc: null, screenshotSrc: null, design: null, screenshot: null });

  const { t } = useTranslation();
  const designImage = useCompareStore((s) => s.designImage);
  const screenshotImage = useCompareStore((s) => s.screenshotImage);
  const compareResult = useCompareStore((s) => s.compareResult);
  const diffImageBase64 = compareResult?.diffImageBase64;
  const geometry = compareResult?.comparisonGeometry;
  const viewMode = useCompareStore((s) => s.viewMode);
  const overlayOpacity = useCompareStore((s) => s.overlayOpacity);
  const setError = useCompareStore((s) => s.setError);

  const { scale, containerRef, transformStyle, resetZoom } = useCanvasZoomPan({
    initialScale: 1,
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    let stale = false;

    const draw = async () => {
      if (!designImage && !screenshotImage) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        return;
      }

      // Use cached images when source hasn't changed
      const cache = imageCacheRef.current;
      let design: HTMLImageElement | null;
      let screenshot: HTMLImageElement | null;

      if (cache.designSrc === designImage) {
        design = cache.design;
      } else {
        design = designImage ? await loadImage(designImage) : null;
        cache.designSrc = designImage;
        cache.design = design;
      }

      if (cache.screenshotSrc === screenshotImage) {
        screenshot = cache.screenshot;
      } else {
        screenshot = screenshotImage ? await loadImage(screenshotImage) : null;
        cache.screenshotSrc = screenshotImage;
        cache.screenshot = screenshot;
      }

      // 画像の読み込みの間に表示が切り替わると、古い画像が新しい表示を上書きする。
      if (stale) return;

      await drawByViewMode({
        canvas,
        ctx,
        viewMode,
        design,
        screenshot,
        overlayOpacity,
        splitPosition,
        dragOffset,
        diffBase64: diffImageBase64,
        geometry,
        isStale: () => stale,
      });
      if (stale) return;

      setIsDiffDrawn(viewMode === "pixel_diff");
      setSplitFrame(
        viewMode === "split_screen" && screenshot
          ? {
              width: canvas.width,
              height: canvas.height,
              shotWidth: screenshot.width,
              shotHeight: screenshot.height,
            }
          : null,
      );
    };

    draw().catch((e) => {
      // 切り替える前の画像の失敗は、今の表示のエラーではない。
      if (!stale) setError(String(e));
    });
    return () => {
      stale = true;
      // 次の絵を描き終えるまで canvas は前の寸法のままなので、枠を重ねない。
      setIsDiffDrawn(false);
    };
  }, [
    designImage,
    screenshotImage,
    diffImageBase64,
    geometry,
    viewMode,
    overlayOpacity,
    splitPosition,
    dragOffset,
    setError,
  ]);

  const handleMouseDown = (e: React.MouseEvent) => {
    draggedRef.current = false;
    pressedAtRef.current = { x: e.clientX, y: e.clientY };
    if (viewMode === "draggable_overlay" || viewMode === "split_screen") {
      setIsDraggingMode(true);
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    const { x: pressedX, y: pressedY } = pressedAtRef.current;
    if (isDraggingMode && Math.hypot(e.clientX - pressedX, e.clientY - pressedY) > DRAG_TOLERANCE) {
      draggedRef.current = true;
    }
    if (viewMode === "draggable_overlay" && isDraggingMode) {
      setDragOffset((prev) => ({
        x: prev.x + e.movementX / scale,
        y: prev.y + e.movementY / scale,
      }));
    }
    if (viewMode === "split_screen" && draggedRef.current && isDraggingMode && canvasRef.current) {
      const rect = canvasRef.current.getBoundingClientRect();
      const x = e.clientX - rect.left;
      setSplitPosition(Math.max(0, Math.min(1, x / rect.width)));
    }
  };

  const handleMouseUp = () => {
    setIsDraggingMode(false);
  };

  const handleClickCapture = (e: React.MouseEvent) => {
    // detail が 0 の click はキーボード操作なので通す。
    if (draggedRef.current && e.detail > 0) e.stopPropagation();
    draggedRef.current = false;
  };

  const isSplit = viewMode === "split_screen";
  const isDiff = viewMode === "pixel_diff" && !!diffImageBase64;
  // 分割と差分とデザインのみは、デザインに無い外枠と案内文を出さない。案内は title に残す。
  const bare = isSplit || isDiff || viewMode === "design_only";

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full overflow-clip"
      data-testid="compare-canvas-container"
    >
      {/* 小さい画像は中央に、大きい画像は操作の列を避けた左上から置く。 */}
      <div className="flex h-full w-full px-[30px] py-[52px]" style={transformStyle}>
        {/* 枠は画像に重ねた別の要素なので、引く操作は画像と枠をまとめた外側で受ける。 */}
        <div
          role="presentation"
          // 重ねた枠が絵を覆うので、案内は絵と枠の共通の親に置く。
          title={bare ? t("canvas.hint") : undefined}
          className="relative m-auto h-fit w-fit shrink-0"
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
          onClickCapture={handleClickCapture}
        >
          <canvas
            ref={canvasRef}
            className={cn(
              "block",
              !bare && "border bg-background",
              viewMode === "draggable_overlay"
                ? "cursor-move"
                : viewMode === "split_screen"
                  ? "cursor-ew-resize"
                  : "cursor-default",
            )}
            role="img"
            aria-label={t("compare.canvasLabel")}
          />
          {isSplit && compareResult && splitFrame && onSelect && (
            <SplitRegions
              result={compareResult}
              frame={splitFrame}
              splitPosition={splitPosition}
              activeKey={activeKey}
              onSelect={onSelect}
            />
          )}
          {isDiff && isDiffDrawn && compareResult && onSelect && (
            <RegionBoxLayer
              result={compareResult}
              activeKey={activeKey}
              onSelect={onSelect}
              dimInactive
            />
          )}
          {(designImage || screenshotImage) && (
            <CanvasTags
              viewMode={viewMode}
              splitPosition={splitPosition}
              hasDesign={!!designImage}
              hasScreenshot={!!screenshotImage}
              hasDiff={!!diffImageBase64}
            />
          )}
        </div>
      </div>
      <div className="absolute right-2 bottom-2 rounded-md bg-card/90 px-2 py-1 text-muted-foreground text-xs shadow-sm backdrop-blur-sm">
        {Math.round(scale * 100)}%
      </div>
      {!bare && (
        <div className="absolute bottom-2 left-2 rounded-md bg-card/90 px-2 py-1 text-muted-foreground text-xs shadow-sm backdrop-blur-sm">
          {t("canvas.hint")}
        </div>
      )}
      <Button
        variant="ghost"
        size="sm"
        className="absolute top-2 right-2 bg-card/90 text-muted-foreground text-xs shadow-sm backdrop-blur-sm hover:bg-card"
        onClick={resetZoom}
      >
        {t("canvas.reset")}
      </Button>
    </div>
  );
}

async function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}
