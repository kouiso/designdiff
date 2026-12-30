import { useEffect, useRef, useState } from "react";

import { useTranslation } from "react-i18next";

import type { CropRegion } from "@figdiff/shared";

import { Button } from "@/component/ui/button";
import { useCompareStore } from "@/store/compare-store";
import { readCssToken } from "@/util/css-token";

export function CropRegionSelector() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [isSelecting, setIsSelecting] = useState(false);
  const [startPos, setStartPos] = useState({ x: 0, y: 0 });
  const [currentPos, setCurrentPos] = useState({ x: 0, y: 0 });

  const { t } = useTranslation();
  const { cropRegion, setCropRegion, designImage, screenshotImage } = useCompareStore();

  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const source = designImage || screenshotImage || "";

  useEffect(() => {
    setImage(null);
    if (!source) return;
    let active = true;
    const img = new Image();
    img.onload = () => {
      if (active) setImage(img);
    };
    img.src = source;
    return () => {
      active = false;
    };
  }, [source]);

  // 狭い窓では canvas を縮めて表示するので、表示上の位置を画素の座標へ戻す。
  const pointOf = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const ratio = canvas.clientWidth > 0 ? canvas.width / canvas.clientWidth : 1;
    return { x: (e.clientX - rect.left) * ratio, y: (e.clientY - rect.top) * ratio };
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    // 画像の寸法を持つ前に始めると、途中で canvas の倍率が変わって範囲がずれる。
    if (source && !image) return;
    const point = pointOf(e);
    if (!point) return;
    const { x, y } = point;

    setStartPos({ x, y });
    setCurrentPos({ x, y });
    setIsSelecting(true);
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!isSelecting) return;

    const point = pointOf(e);
    if (point) setCurrentPos(point);
  };

  const handleMouseUp = () => {
    if (!isSelecting) return;

    const x = Math.min(startPos.x, currentPos.x);
    const y = Math.min(startPos.y, currentPos.y);
    const width = Math.abs(currentPos.x - startPos.x);
    const height = Math.abs(currentPos.y - startPos.y);

    if (width > 10 && height > 10) {
      const region: CropRegion = {
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(width),
        height: Math.round(height),
      };
      setCropRegion(region);
    }

    setIsSelecting(false);
  };

  // 画像を読み込んだ時点で寸法と絵を用意する。欄は開くたびに作り直されるので、
  // 選び始めるのを待つと、空の canvas を見せたまま最初のドラッグを受けることになる。
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !image) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    canvas.width = image.width;
    canvas.height = image.height;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0);

    const region = isSelecting
      ? {
          x: Math.min(startPos.x, currentPos.x),
          y: Math.min(startPos.y, currentPos.y),
          width: Math.abs(currentPos.x - startPos.x),
          height: Math.abs(currentPos.y - startPos.y),
        }
      : cropRegion;
    if (!region) return;

    ctx.strokeStyle = readCssToken("--cobalt", "#3b82f6");
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 5]);
    ctx.strokeRect(region.x, region.y, region.width, region.height);

    ctx.fillStyle = readCssToken("--cobalt-soft", "rgba(59,130,246,0.1)");
    ctx.fillRect(region.x, region.y, region.width, region.height);
  }, [image, cropRegion, isSelecting, startPos, currentPos]);

  const handleClearRegion = () => {
    setCropRegion(null);
  };

  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        <Button size="sm" variant={isSelecting ? "default" : "outline"}>
          {isSelecting ? t("crop.selecting") : t("crop.selectRegion")}
        </Button>
        {cropRegion && (
          <>
            <span className="text-muted-foreground text-sm">
              x: {cropRegion.x}, y: {cropRegion.y}, w: {cropRegion.width}, h: {cropRegion.height}
            </span>
            <Button size="sm" variant="ghost" onClick={handleClearRegion}>
              {t("crop.clear")}
            </Button>
          </>
        )}
      </div>

      <div className="relative">
        <canvas
          ref={canvasRef}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
          className="h-auto max-w-full cursor-crosshair border bg-muted"
          role="img"
          aria-label={t("crop.canvasLabel")}
        />
      </div>
    </div>
  );
}
