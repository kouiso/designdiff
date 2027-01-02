import { afterEach, describe, expect, it, vi } from "vitest";

import { useOverlayStore } from "@/store/overlay-store";
import { useSettingStore } from "@/store/setting-store";

import { compareAnimationImages } from "./animation-comparison";
import { computeLiveDiff } from "./live-diff";

// jsdom は PNG を復号できないので、画素の読み出しだけを差し替える。画素の比較は本物を通す。
vi.mock("@/util/canvas-image", () => {
  const side = 4;
  const solid = (gray: number) => {
    const data = new Uint8ClampedArray(side * side * 4).fill(gray);
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    return new ImageData(data, side, side);
  };
  return {
    loadImageElement: vi.fn(async (base64: string) => ({
      naturalWidth: side,
      naturalHeight: side,
      gray: base64.includes("gray")
        ? Number(base64.split("gray")[1])
        : base64.endsWith("design")
          ? 128
          : 150,
    })),
    imageElementToData: vi.fn((image: { gray: number }) => solid(image.gray)),
    cropImageSource: vi.fn(),
    resizeImageData: vi.fn(),
    resizeImageDataContainTop: vi.fn(),
    imageDataToCanvas: vi.fn(() => ({ toDataURL: () => "data:image/png;base64,canvas" })),
    imageDataToBase64: vi.fn(() => "diff"),
  };
});

// 灰色 128 と 150 の差は、しきい値 0.02 では全 16 画素が差になり、0.5 では差にならない。
const cases = [
  { threshold: 0.02, matchRate: 0 },
  { threshold: 0.5, matchRate: 100 },
];

describe("しきい値の設定と実際の画素比較", () => {
  afterEach(() => useSettingStore.setState({ defaultThreshold: 0.1 }));

  it.each(cases)("ライブ差分: しきい値 $threshold", async ({ threshold, matchRate }) => {
    useSettingStore.setState({ defaultThreshold: threshold });

    const result = await computeLiveDiff({
      designImageBase64: "design",
      screenshotBase64: "shot",
      measureScale: false,
    });

    expect(result.matchRate).toBe(matchRate);
  });

  it.each(cases)("画面の差分表示: しきい値 $threshold", async ({ threshold, matchRate }) => {
    useSettingStore.setState({ defaultThreshold: threshold });
    vi.mocked(window.electronAPI.overlay.captureScreenshot).mockResolvedValue("shot");
    useOverlayStore.setState({ overlayImageBase64: "design", isOpen: true });

    await useOverlayStore.getState().runPixelDiff();

    expect(useOverlayStore.getState().pixelDiffError).toBeNull();
    expect(useOverlayStore.getState().pixelDiffMatchRate).toBe(matchRate);
  });

  it.each(cases)("アニメーション比較: しきい値 $threshold", async ({ threshold, matchRate }) => {
    useSettingStore.setState({ defaultThreshold: threshold });

    const result = await compareAnimationImages({
      designFrames: [{ image: "design", atMs: 0 }],
      implFrames: [{ image: "shot", atMs: 0 }],
    });

    expect(result.frames[0]?.matchRate).toBe(matchRate / 100);
  });

  // 設計は 100ms ごとに 100 → 140 → 180 の灰色になる。実装はそれが遅れて現れる。
  const grayFrames = (frames: [number, number][]) =>
    frames.map(([gray, atMs]) => ({ image: `gray${gray}`, atMs }));
  const delays = [
    {
      delayMs: 100,
      status: "PASS",
      implFrames: grayFrames([
        [100, 0],
        [100, 100],
        [140, 200],
        [180, 300],
      ]),
    },
    {
      delayMs: 200,
      status: "FAIL",
      implFrames: grayFrames([
        [100, 0],
        [100, 200],
        [140, 300],
        [180, 400],
      ]),
    },
  ];

  it.each(delays.flatMap((delay) => [0.1, 0.5].map((threshold) => ({ ...delay, threshold }))))(
    "複数の設計: $delayMs ms の遅れはしきい値 $threshold でも $status",
    async ({ delayMs, status, implFrames, threshold }) => {
      useSettingStore.setState({ defaultThreshold: threshold });

      const result = await compareAnimationImages({
        designFrames: grayFrames([
          [100, 0],
          [140, 100],
          [180, 200],
        ]),
        implFrames,
      });

      expect(result.temporal.maxAbsDriftMs).toBe(delayMs);
      expect(result.temporal.status).toBe(status);
    },
  );
});
