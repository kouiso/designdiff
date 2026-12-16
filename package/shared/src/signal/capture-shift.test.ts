import { describe, expect, it } from "vitest";

import { correctCaptureShiftPixels, detectCaptureShift } from "./capture-shift.js";

const fillNoiseRows = (pixels: Uint8ClampedArray, width: number, height: number): void => {
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let state = (x + 1) * 2654435761 + (y + 1) * 2246822519;
      state ^= state >>> 13;
      state = Math.imul(state, 1274126177);
      const ink = (state >>> 0) % 100 < 25;
      const offset = (y * width + x) * 4;
      const value = ink ? 0 : 255;
      pixels[offset] = value;
      pixels[offset + 1] = value;
      pixels[offset + 2] = value;
      pixels[offset + 3] = 255;
    }
  }
};

describe("capture shift correction", () => {
  it("detects a shifted scroll section and estimates the fixed-section boundary", () => {
    const width = 48;
    const height = 500;
    const shift = 24;
    const boundary = 300;
    const design = new Uint8ClampedArray(width * height * 4);
    const screenshot = new Uint8ClampedArray(width * height * 4);
    fillNoiseRows(design, width, height);
    for (let y = 0; y < height; y += 1) {
      const sourceY = y < boundary ? y + shift : y;
      if (sourceY >= height) continue;
      screenshot.set(
        design.subarray(sourceY * width * 4, (sourceY + 1) * width * 4),
        y * width * 4,
      );
    }

    expect(detectCaptureShift(design, screenshot, width, height)).toEqual({
      dy: -shift,
      startY: 0,
      endY: boundary,
      supportBandCount: 2,
    });
  });

  it("detects a short top-system-ui shift that the coarse bands cannot support", () => {
    const width = 48;
    const height = 500;
    const shift = 16;
    const boundary = 100;
    const design = new Uint8ClampedArray(width * height * 4);
    const screenshot = new Uint8ClampedArray(width * height * 4);
    fillNoiseRows(design, width, height);
    for (let y = 0; y < height; y += 1) {
      const sourceY = y < boundary ? y + shift : y;
      if (sourceY >= height) continue;
      screenshot.set(
        design.subarray(sourceY * width * 4, (sourceY + 1) * width * 4),
        y * width * 4,
      );
    }

    expect(detectCaptureShift(design, screenshot, width, height)).toEqual({
      dy: -shift,
      startY: 0,
      endY: boundary,
      supportBandCount: 0,
    });
  });

  it("estimates the fixed-section boundary inside the first non-supporting band", () => {
    const width = 48;
    const height = 600;
    const shift = 24;
    const boundary = 350;
    const design = new Uint8ClampedArray(width * height * 4);
    const screenshot = new Uint8ClampedArray(width * height * 4);
    fillNoiseRows(design, width, height);
    for (let y = 0; y < height; y += 1) {
      const sourceY = y < boundary ? y + shift : y;
      if (sourceY >= height) continue;
      screenshot.set(
        design.subarray(sourceY * width * 4, (sourceY + 1) * width * 4),
        y * width * 4,
      );
    }

    expect(detectCaptureShift(design, screenshot, width, height)).toMatchObject({
      dy: -shift,
      startY: 0,
      endY: boundary,
    });
  });

  it("keeps a fixed header outside the shifted section", () => {
    const width = 48;
    const height = 600;
    const shift = 24;
    const startY = 208;
    const endY = 350;
    const design = new Uint8ClampedArray(width * height * 4);
    const screenshot = new Uint8ClampedArray(width * height * 4);
    fillNoiseRows(design, width, height);
    for (let y = 0; y < height; y += 1) {
      const shifted = y >= startY && y < endY;
      const sourceY = shifted ? y + shift : y;
      if (sourceY >= height) continue;
      screenshot.set(
        design.subarray(sourceY * width * 4, (sourceY + 1) * width * 4),
        y * width * 4,
      );
    }

    const detected = detectCaptureShift(design, screenshot, width, height);
    expect(detected).toMatchObject({ dy: -shift, startY, endY });
    if (!detected) throw new Error("capture shift was not detected");
    const corrected = correctCaptureShiftPixels(screenshot, width, height, detected);
    if (!corrected) throw new Error("capture shift correction was not produced");

    const rowOffset = (y: number) => y * width * 4;
    // 固定ヘッダは元の画素のまま残し、真空帯はずれた区間の先頭に限定する。
    expect(corrected.vacuumPixelCount).toBe(width * shift);
    expect(corrected.vacuumMask[startY * width]).toBe(1);
    expect(corrected.vacuumMask[(startY + shift - 1) * width]).toBe(1);
    expect(corrected.vacuumMask[(startY - 1) * width]).toBe(0);
    expect(corrected.vacuumMask[(startY + shift) * width]).toBe(0);
    expect([...corrected.pixels.subarray(rowOffset(0), rowOffset(startY))]).toEqual([
      ...screenshot.subarray(rowOffset(0), rowOffset(startY)),
    ]);
  });

  it("does not turn a uniform whole-image shift into a sectional capture shift", () => {
    const width = 48;
    const height = 600;
    const shift = 24;
    const design = new Uint8ClampedArray(width * height * 4);
    const screenshot = new Uint8ClampedArray(width * height * 4);
    fillNoiseRows(design, width, height);
    for (let y = 0; y < height; y += 1) {
      const sourceY = y + shift;
      if (sourceY >= height) continue;
      screenshot.set(
        design.subarray(sourceY * width * 4, (sourceY + 1) * width * 4),
        y * width * 4,
      );
    }

    // 固定帯へ戻らない一様な移動は撮影断面ではなく実配置差か全体平行移動。
    // 断面補正で消すと、本来検出すべき位置ずれを隠す。
    expect(detectCaptureShift(design, screenshot, width, height)).toBeUndefined();
  });

  it("shifts only the captured section and marks the missing top rows as vacuum", () => {
    const width = 2;
    const height = 8;
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 4;
        pixels[offset] = y * 20;
        pixels[offset + 1] = x * 80;
        pixels[offset + 2] = 10;
        pixels[offset + 3] = 255;
      }
    }

    const corrected = correctCaptureShiftPixels(pixels, width, height, {
      dy: -2,
      startY: 0,
      endY: 5,
      supportBandCount: 2,
    });

    if (!corrected) throw new Error("capture shift correction was not produced");
    expect(corrected.vacuumPixelCount).toBe(width * 2);
    expect([...corrected.vacuumMask]).toEqual([1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const redAt = (x: number, y: number) => corrected.pixels[(y * width + x) * 4];
    expect(redAt(0, 2)).toBe(0);
    expect(redAt(0, 3)).toBe(20);
    expect(redAt(0, 4)).toBe(40);
    expect(redAt(0, 5)).toBe(100);
    expect(redAt(0, 7)).toBe(140);
  });

  it("does not detect a sectional shift in a blank or invalid image", () => {
    const blank = new Uint8ClampedArray(40 * 240 * 4).fill(255);
    expect(detectCaptureShift(blank, blank, 40, 240)).toBeUndefined();
    expect(detectCaptureShift(new Uint8ClampedArray(4), blank, 40, 240)).toBeUndefined();
  });
});
