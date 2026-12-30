import type { IgnoreRegionCoordinateContext } from "@figdiff/shared";

/** 表示枠 (比較キャンバスの座標) の中に、元画像をどこへ何倍の大きさで置くか。 */
export interface ImagePlacement {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SidePlacements {
  canvas: { width: number; height: number };
  design: ImagePlacement;
  screenshot: ImagePlacement;
}

/**
 * compareImages の座標変換を表示側で再現する。課題の枠はキャンバス座標なので、
 * 範囲指定や寸法違いがあるときに画像をそのまま並べると枠が画像とずれる。
 */
export function placeSides(geometry: IgnoreRegionCoordinateContext): SidePlacements {
  const canvas = { width: geometry.canvas_width, height: geometry.canvas_height };
  const design = { width: geometry.design_original_width, height: geometry.design_original_height };
  const shot = {
    width: geometry.screenshot_original_width,
    height: geometry.screenshot_original_height,
  };
  const crop = geometry.crop_region;
  const designSource = crop ?? { x: 0, y: 0, ...design };
  const designScale = Math.min(
    canvas.width / designSource.width,
    canvas.height / designSource.height,
  );
  const shotScaleX = shot.width / design.width;
  const shotScaleY = shot.height / design.height;
  const shotSource = crop
    ? {
        x: Math.round(crop.x * shotScaleX),
        y: Math.round(crop.y * shotScaleY),
        width: Math.round(crop.width * shotScaleX),
      }
    : { x: 0, y: 0, width: shot.width };
  const shotScale = canvas.width / shotSource.width;

  return {
    canvas,
    design: {
      left: (canvas.width - designSource.width * designScale) / 2 - designSource.x * designScale,
      top: 0 - designSource.y * designScale,
      width: design.width * designScale,
      height: design.height * designScale,
    },
    screenshot: {
      left: 0 - shotSource.x * shotScale,
      top: 0 - shotSource.y * shotScale,
      width: shot.width * shotScale,
      height: shot.height * shotScale,
    },
  };
}
