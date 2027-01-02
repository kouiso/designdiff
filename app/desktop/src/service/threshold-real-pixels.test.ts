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
  // 白地の小さな箱は、濃さが違っても合否が PASS になる。合否に頼らず時刻の対応づけを見るために使う。
  const boxed = (gray: number) => {
    const data = new Uint8ClampedArray(360 * 270 * 4).fill(255);
    for (let y = 100; y < 112; y += 1) {
      for (let x = 130; x < 142; x += 1) {
        const offset = (y * 360 + x) * 4;
        data.fill(gray, offset, offset + 3);
      }
    }
    return new ImageData(data, 360, 270);
  };
  return {
    loadImageElement: vi.fn(async (base64: string) =>
      base64.includes("box")
        ? { naturalWidth: 360, naturalHeight: 270, box: true, gray: Number(base64.split("box")[1]) }
        : {
            naturalWidth: side,
            naturalHeight: side,
            box: false,
            gray: base64.endsWith("design") ? 128 : 150,
          },
    ),
    imageElementToData: vi.fn((image: { box: boolean; gray: number }) =>
      image.box ? boxed(image.gray) : solid(image.gray),
    ),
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

  // 設計は 100ms ごとに 100 → 140 → 180 の灰色の箱を出す。実装はそれが遅れて現れる。
  const boxFrames = (frames: [number, number][]) =>
    frames.map(([gray, atMs]) => ({ image: `box${gray}`, atMs }));
  const delays = [
    {
      delayMs: 100,
      status: "PASS",
      implFrames: boxFrames([
        [100, 0],
        [100, 100],
        [140, 200],
        [180, 300],
      ]),
    },
    {
      delayMs: 200,
      status: "FAIL",
      implFrames: boxFrames([
        [100, 0],
        [100, 200],
        [140, 300],
        [180, 400],
      ]),
    },
  ];

  // 濃さの差が小さい動きは 0.1 では全部同じ絵に見える。
  const toFaint = (frames: { image: string; atMs: number }[]) =>
    frames.map(({ image, atMs }) => ({
      image: `box${200 + ((Number(image.slice(3)) - 100) * 3) / 10}`,
      atMs,
    }));
  const alignCases = [
    { threshold: 0.02, faint: true },
    { threshold: 0.1, faint: false },
    { threshold: 0.5, faint: false },
  ];

  // 360x270 の画素比較は、網羅率の計測つきだと既定の 5 秒を超える。
  it.each(
    delays.flatMap((delay) => alignCases.map((value) => ({ ...delay, ...value }))),
  )("複数の設計: $delayMs ms の遅れはしきい値 $threshold でも $status", async ({
    delayMs,
    status,
    implFrames,
    threshold,
    faint,
  }) => {
    useSettingStore.setState({ defaultThreshold: threshold });

    const designFrames = boxFrames([
      [100, 0],
      [140, 100],
      [180, 200],
    ]);
    const result = await compareAnimationImages({
      designFrames: faint ? toFaint(designFrames) : designFrames,
      implFrames: faint ? toFaint(implFrames) : implFrames,
    });

    expect(result.temporal.maxAbsDriftMs).toBe(delayMs);
    expect(result.temporal.status).toBe(status);
  }, 30_000);
});
