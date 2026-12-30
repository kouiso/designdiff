import { describe, expect, it } from "vitest";

import { placeSides } from "./side-by-side-placement";

const base = {
  canvas_width: 400,
  canvas_height: 800,
  design_original_width: 200,
  design_original_height: 400,
  screenshot_original_width: 400,
  screenshot_original_height: 800,
};

describe("placeSides", () => {
  it("倍率違いのデザインは、キャンバス幅いっぱいに拡大する", () => {
    const { design, screenshot } = placeSides(base);

    expect(design).toEqual({ left: 0, top: 0, width: 400, height: 800 });
    expect(screenshot).toEqual({ left: 0, top: 0, width: 400, height: 800 });
  });

  it("縦に余るデザインは、比を保って上寄せ・左右中央に置く", () => {
    const { design } = placeSides({ ...base, design_original_height: 800 });

    expect(design).toEqual({ left: 100, top: 0, width: 200, height: 800 });
  });

  it("範囲指定があると、両方の画像を指定した範囲だけ見える位置へずらす", () => {
    const { design, screenshot } = placeSides({
      ...base,
      canvas_width: 100,
      canvas_height: 200,
      crop_region: { x: 50, y: 100, width: 50, height: 100 },
    });

    expect(design).toEqual({ left: -100, top: -200, width: 400, height: 800 });
    expect(screenshot).toEqual({ left: -100, top: -200, width: 400, height: 800 });
  });
});
