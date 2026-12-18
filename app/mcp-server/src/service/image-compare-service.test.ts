import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import type { CompareDesignResult } from "@figdiff/shared";

vi.mock("pixelmatch");
vi.mock("@figdiff/shared", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    clusterDiffPixels: vi.fn(() => []),
    generateMatchSuggestion: vi.fn(() => "Perfect match!"),
    matchDiffRegionsToNodes: vi.fn((regions: unknown[]) => regions),
  };
});

interface MockSharpInstance {
  metadata: ReturnType<typeof vi.fn>;
  resize: ReturnType<typeof vi.fn>;
  ensureAlpha: ReturnType<typeof vi.fn>;
  raw: ReturnType<typeof vi.fn>;
  extract: ReturnType<typeof vi.fn>;
  png: ReturnType<typeof vi.fn>;
  composite: ReturnType<typeof vi.fn>;
  toBuffer: ReturnType<typeof vi.fn>;
}

const createMockSharpInstance = (metadata: {
  width: number;
  height: number;
}): MockSharpInstance => {
  const instance: MockSharpInstance = {
    metadata: vi.fn().mockResolvedValue({ ...metadata, channels: 4 }),
    resize: vi.fn(),
    ensureAlpha: vi.fn(),
    raw: vi.fn(),
    extract: vi.fn(),
    png: vi.fn(),
    composite: vi.fn(),
    toBuffer: vi.fn().mockResolvedValue(Buffer.alloc(metadata.width * metadata.height * 4)),
  };
  instance.resize.mockReturnValue(instance);
  instance.ensureAlpha.mockReturnValue(instance);
  instance.raw.mockReturnValue(instance);
  instance.extract.mockReturnValue(instance);
  instance.png.mockReturnValue(instance);
  instance.composite.mockReturnValue(instance);
  return instance;
};

const mockSharpFn = vi.fn();

vi.mock("sharp", () => ({
  default: mockSharpFn,
}));

describe("compareImages", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    mockSharpFn.mockReset();
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("同一画像を比較すると diffPixelCount が 0 になること", async () => {
    const pixelmatchMock = await import("pixelmatch");

    const width = 10;
    const height = 10;
    const mockInstance = createMockSharpInstance({ width, height });

    mockSharpFn.mockReturnValue(mockInstance);
    vi.mocked(pixelmatchMock.default).mockReturnValue(0);

    const { compareImages } = await import("./image-compare-service.js");

    const dummyBase64 = Buffer.alloc(100).toString("base64");
    const result: CompareDesignResult = await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
    });

    expect(result.diffPixelCount).toBe(0);
    expect(result.matchRate).toBe(100);
    expect(result.gridSummary?.cells[0]).toMatchObject({
      diffPixels: 0,
      totalPixels: 100,
      matchRate: 100,
    });
    expect(result.diffReport?.aggregateVerdict).toBeDefined();
  });

  it("入力が作業ピクセル上限を超えるときスクリーンショットを上限内に縮小すること", async () => {
    const pixelmatchMock = await import("pixelmatch");

    // 6000x4200 = 25.2M px は MAX_COMPARE_PIXELS (24M) を超える。
    // 最初の 2 回の metadata (design / screenshot) は超過寸法を返し、
    // cap resize 後の再 metadata は縮小済みの小寸法を返してテストを軽量に保つ。
    const oversized = { width: 6000, height: 4200, channels: 4 };
    const capped = { width: 100, height: 100, channels: 4 };
    const instance = createMockSharpInstance({ width: 100, height: 100 });
    instance.metadata
      .mockResolvedValueOnce(oversized)
      .mockResolvedValueOnce(oversized)
      .mockResolvedValue(capped);

    mockSharpFn.mockReturnValue(instance);
    vi.mocked(pixelmatchMock.default).mockReturnValue(0);

    const { compareImages } = await import("./image-compare-service.js");

    const dummyBase64 = Buffer.alloc(100).toString("base64");
    const result = await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
    });

    // cap resize が呼ばれ、その出力ピクセル数は上限以内であること。
    const capResizeCall = instance.resize.mock.calls.find(
      (call): call is [number, number] =>
        typeof call[0] === "number" &&
        typeof call[1] === "number" &&
        call[0] < 6000 &&
        call[1] < 4200,
    );
    expect(capResizeCall).toBeDefined();
    expect(
      (capResizeCall as [number, number])[0] * (capResizeCall as [number, number])[1],
    ).toBeLessThanOrEqual(24_000_000);
    // normalization は撮影時の native 寸法 (縮小前) を報告し続けること。
    expect(result.normalization?.screenshotWidth).toBe(6000);
    expect(result.normalization?.screenshotHeight).toBe(4200);
  });

  it("24M超40M以下のstitched画像ではsystem UI座標を縮小後の実寸へ揃えること", async () => {
    const { scaleComparisonGeometry } = await import("./image-compare-service.js");
    const nativeWidth = 1080;
    const nativeHeight = 30_000;
    const capScale = Math.sqrt(24_000_000 / (nativeWidth * nativeHeight));
    const workingWidth = Math.floor(nativeWidth * capScale);
    const workingHeight = Math.floor(nativeHeight * capScale);

    const scaled = scaleComparisonGeometry(
      {
        cropRegion: { x: 0, y: 2400, width: nativeWidth, height: 4800 },
        ignoreRegions: [
          { x: 0, y: 0, width: nativeWidth, height: 72, label: "system:status-bar" },
          {
            x: 0,
            y: nativeHeight - 72,
            width: nativeWidth,
            height: 72,
            label: "system:navigation-bar",
          },
        ],
        verifiedSystemUiTopInset: 72,
      },
      { width: nativeWidth, height: nativeHeight },
      { width: workingWidth, height: workingHeight },
    );

    expect(nativeWidth * nativeHeight).toBeGreaterThan(24_000_000);
    expect(nativeWidth * nativeHeight).toBeLessThanOrEqual(40_000_000);
    expect(workingWidth * workingHeight).toBeLessThanOrEqual(24_000_000);
    expect(scaled.verifiedSystemUiTopInset).toBe(62);
    expect(scaled.ignoreRegions).toEqual([
      { x: 0, y: 0, width: workingWidth, height: 62, label: "system:status-bar" },
      {
        x: 0,
        y: workingHeight - 62,
        width: workingWidth,
        height: 62,
        label: "system:navigation-bar",
      },
    ]);
    expect(scaled.cropRegion).toEqual({
      x: 0,
      y: 2065,
      width: workingWidth,
      height: 4132,
    });
  });

  it.each([
    0,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ])("scaleComparisonGeometryは同寸法でも無効な画像寸法を弾くこと (%s)", async (invalidDimension) => {
    const { scaleComparisonGeometry } = await import("./image-compare-service.js");
    const geometry = { cropRegion: { x: 0, y: 0, width: 10, height: 10 } };

    expect(() =>
      scaleComparisonGeometry(
        geometry,
        { width: invalidDimension, height: invalidDimension },
        { width: invalidDimension, height: invalidDimension },
      ),
    ).toThrow(/dimensions must be positive/);
  });

  it("gridSummary でセル別の matchRate と diffPixels を返すこと", async () => {
    const pixelmatchMock = await import("pixelmatch");

    const width = 640;
    const height = 320;
    const mockInstance = createMockSharpInstance({ width, height });

    mockSharpFn.mockReturnValue(mockInstance);
    vi.mocked(pixelmatchMock.default).mockImplementation((_design, _screenshot, diffPixels) => {
      for (const pixelIndex of [0, 1, 321]) {
        const offset = pixelIndex * 4;
        diffPixels[offset] = 255;
        diffPixels[offset + 1] = 0;
        diffPixels[offset + 2] = 0;
        diffPixels[offset + 3] = 255;
      }
      return 3;
    });

    const { compareImages } = await import("./image-compare-service.js");

    const dummyBase64 = Buffer.alloc(100).toString("base64");
    const result = await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
      ignoreRegions: [{ x: 0, y: 0, width: 1, height: 1 }],
    });

    expect(result.gridSummary).toMatchObject({ rows: 1, cols: 2 });
    expect(result.gridSummary?.cells).toHaveLength(2);
    expect(result.gridSummary?.cells[0]).toMatchObject({
      row: 0,
      col: 0,
      x: 0,
      y: 0,
      width: 320,
      height: 320,
      diffPixels: 1,
      totalPixels: 102399,
    });
    expect(result.gridSummary?.cells[0]?.matchRate).toBe(100);
    expect(result.gridSummary?.cells[1]).toMatchObject({
      row: 0,
      col: 1,
      x: 320,
      y: 0,
      width: 320,
      height: 320,
      diffPixels: 1,
      totalPixels: 102400,
    });
  });

  it("サイズ不一致の場合に resize が呼ばれること", async () => {
    const pixelmatchMock = await import("pixelmatch");

    const designMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const screenshotMetadataInstance = createMockSharpInstance({
      width: 200,
      height: 200,
    });
    const designResizeInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const resizedDesignInstance = createMockSharpInstance({
      width: 200,
      height: 200,
    });
    const designRawInstance = createMockSharpInstance({
      width: 200,
      height: 200,
    });
    const screenshotRawInstance = createMockSharpInstance({
      width: 200,
      height: 200,
    });
    const diffImageInstance = createMockSharpInstance({
      width: 200,
      height: 200,
    });

    designResizeInstance.resize.mockReturnValue(resizedDesignInstance);
    mockSharpFn
      .mockReturnValueOnce(designMetadataInstance)
      .mockReturnValueOnce(screenshotMetadataInstance)
      .mockReturnValueOnce(designResizeInstance)
      .mockReturnValueOnce(resizedDesignInstance)
      .mockReturnValueOnce(screenshotMetadataInstance)
      .mockReturnValueOnce(designRawInstance)
      .mockReturnValueOnce(screenshotRawInstance)
      .mockReturnValueOnce(diffImageInstance);
    vi.mocked(pixelmatchMock.default).mockReturnValue(0);

    const { compareImages } = await import("./image-compare-service.js");

    const dummyBase64 = Buffer.alloc(100).toString("base64");
    await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
    });

    expect(designResizeInstance.resize).toHaveBeenCalledWith(200, 200);
  });

  it("cropRegion指定時はデザイン画像をスクリーンショット幅にresizeしてからcropすること", async () => {
    const pixelmatchMock = await import("pixelmatch");

    const designMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 200,
    });
    const screenshotMetadataInstance = createMockSharpInstance({
      width: 200,
      height: 400,
    });
    const designResizeInstance = createMockSharpInstance({
      width: 100,
      height: 200,
    });
    const resizedDesignInstance = createMockSharpInstance({
      width: 200,
      height: 400,
    });
    const designCropMetadataInstance = createMockSharpInstance({
      width: 200,
      height: 400,
    });
    const designCropInstance = createMockSharpInstance({
      width: 200,
      height: 100,
    });
    const screenshotCropMetadataInstance = createMockSharpInstance({
      width: 200,
      height: 400,
    });
    const screenshotCropInstance = createMockSharpInstance({
      width: 200,
      height: 100,
    });
    const croppedDesignMetadataInstance = createMockSharpInstance({
      width: 200,
      height: 100,
    });
    const croppedScreenshotMetadataInstance = createMockSharpInstance({
      width: 200,
      height: 100,
    });
    const designRawInstance = createMockSharpInstance({
      width: 200,
      height: 100,
    });
    const screenshotRawInstance = createMockSharpInstance({
      width: 200,
      height: 100,
    });
    const diffImageInstance = createMockSharpInstance({
      width: 200,
      height: 100,
    });

    designResizeInstance.resize.mockReturnValue(resizedDesignInstance);
    mockSharpFn
      .mockReturnValueOnce(designMetadataInstance)
      .mockReturnValueOnce(screenshotMetadataInstance)
      .mockReturnValueOnce(designResizeInstance)
      .mockReturnValueOnce(designCropMetadataInstance)
      .mockReturnValueOnce(designCropInstance)
      .mockReturnValueOnce(screenshotCropMetadataInstance)
      .mockReturnValueOnce(screenshotCropInstance)
      .mockReturnValueOnce(croppedDesignMetadataInstance)
      .mockReturnValueOnce(croppedScreenshotMetadataInstance)
      .mockReturnValueOnce(designRawInstance)
      .mockReturnValueOnce(screenshotRawInstance)
      .mockReturnValueOnce(diffImageInstance);
    vi.mocked(pixelmatchMock.default).mockReturnValue(0);

    const { compareImages } = await import("./image-compare-service.js");

    const dummyBase64 = Buffer.alloc(100).toString("base64");
    await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
      cropRegion: { x: 0, y: 10, width: 200, height: 100 },
    });

    expect(designResizeInstance.resize).toHaveBeenCalledWith(200, 400);
    expect(designCropInstance.extract).toHaveBeenCalledWith({
      left: 0,
      top: 10,
      width: 200,
      height: 100,
    });
    expect(designResizeInstance.resize.mock.invocationCallOrder[0]).toBeLessThan(
      designCropInstance.extract.mock.invocationCallOrder[0],
    );
    expect(vi.mocked(pixelmatchMock.default)).toHaveBeenCalledWith(
      expect.any(Uint8ClampedArray),
      expect.any(Uint8ClampedArray),
      expect.any(Uint8ClampedArray),
      200,
      100,
      { checkerboard: false, threshold: 0.1, diffMask: true },
    );
  });

  it("高さが異なる画像でも全体が収まるcropは同じ矩形で適用すること", async () => {
    const pixelmatchMock = await import("pixelmatch");
    const metadata = [
      { width: 100, height: 100 },
      { width: 100, height: 200 },
      { width: 100, height: 100 },
      { width: 100, height: 50 },
      { width: 100, height: 200 },
      { width: 100, height: 50 },
      { width: 100, height: 50 },
      { width: 100, height: 50 },
    ];
    const instances = Array.from({ length: 10 }, () =>
      createMockSharpInstance({ width: 100, height: 50 }),
    );
    for (const [index, instance] of instances.entries()) {
      if (metadata[index]) instance.metadata.mockResolvedValue(metadata[index]);
    }
    const queue = [...instances];
    mockSharpFn.mockImplementation(
      () => queue.shift() ?? createMockSharpInstance({ width: 100, height: 50 }),
    );
    vi.mocked(pixelmatchMock.default).mockReturnValue(0);

    const { compareImages } = await import("./image-compare-service.js");
    const dummyBase64 = Buffer.alloc(100).toString("base64");
    const result = await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
      cropRegion: { x: 0, y: 50, width: 100, height: 50 },
    });

    expect(instances[3].extract).toHaveBeenCalledWith({ left: 0, top: 50, width: 100, height: 50 });
    expect(instances[5].extract).toHaveBeenCalledWith({ left: 0, top: 50, width: 100, height: 50 });
    expect(result.normalization?.cropApplied).toBe(true);
    expect(result.normalization?.workingCropRegion).toEqual({
      x: 0,
      y: 50,
      width: 100,
      height: 50,
    });
  });

  it.each([
    [100, 200],
    [200, 100],
  ])("共通crop範囲が無い場合は両画像を切り出さないこと (%i/%i)", async (designHeight, screenshotHeight) => {
    const pixelmatchMock = await import("pixelmatch");
    const instances = Array.from({ length: 8 }, () =>
      createMockSharpInstance({ width: 100, height: 200 }),
    );
    instances[0].metadata.mockResolvedValue({ width: 100, height: designHeight });
    instances[1].metadata.mockResolvedValue({ width: 100, height: screenshotHeight });
    for (const instance of instances) {
      instance.toBuffer.mockResolvedValue(Buffer.alloc(100 * 200 * 4));
    }
    const queue = [...instances];
    mockSharpFn.mockImplementation(
      () => queue.shift() ?? createMockSharpInstance({ width: 100, height: 200 }),
    );
    vi.mocked(pixelmatchMock.default).mockReturnValue(0);

    const { compareImages } = await import("./image-compare-service.js");
    const dummyBase64 = Buffer.alloc(100).toString("base64");
    const result = await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
      cropRegion: { x: 0, y: 150, width: 100, height: 50 },
    });

    expect(result.normalization?.cropApplied).toBe(false);
    expect(result.normalization?.cropRegion).toBeUndefined();
    expect(instances.every((instance) => instance.extract.mock.calls.length === 0)).toBe(true);
  });

  it.each([
    [100, 200],
    [200, 100],
  ])("片側だけcrop領域が切り詰められる場合は適用しないこと (%i/%i)", async (designHeight, screenshotHeight) => {
    const pixelmatchMock = await import("pixelmatch");
    const instances = Array.from({ length: 8 }, () =>
      createMockSharpInstance({ width: 100, height: 200 }),
    );
    instances[0].metadata.mockResolvedValue({ width: 100, height: designHeight });
    instances[1].metadata.mockResolvedValue({ width: 100, height: screenshotHeight });
    for (const instance of instances) {
      instance.toBuffer.mockResolvedValue(Buffer.alloc(100 * 200 * 4));
    }
    const queue = [...instances];
    mockSharpFn.mockImplementation(
      () => queue.shift() ?? createMockSharpInstance({ width: 100, height: 200 }),
    );
    vi.mocked(pixelmatchMock.default).mockReturnValue(0);

    const { compareImages } = await import("./image-compare-service.js");
    const result = await compareImages({
      designBase64: Buffer.alloc(100).toString("base64"),
      screenshotBase64: Buffer.alloc(100).toString("base64"),
      cropRegion: { x: 0, y: 0, width: 100, height: 200 },
    });

    expect(result.normalization?.cropApplied).toBe(false);
    expect(instances.every((instance) => instance.extract.mock.calls.length === 0)).toBe(true);
  });

  it.each([
    200, 100,
  ])("crop中止時のmaskを元画像の位置へ戻すか拒否すること (%i)", async (screenshotHeight) => {
    const pixelmatchMock = await import("pixelmatch");
    const instances = Array.from({ length: 10 }, () =>
      createMockSharpInstance({ width: 100, height: 200 }),
    );
    instances[0].metadata.mockResolvedValue({ width: 100, height: 100 });
    instances[1].metadata.mockResolvedValue({ width: 100, height: screenshotHeight });
    for (const instance of instances)
      instance.toBuffer.mockImplementation(async () => Buffer.alloc(100 * 200 * 4, 255));
    const queue = [...instances];
    mockSharpFn.mockImplementation(
      () => queue.shift() ?? createMockSharpInstance({ width: 100, height: 200 }),
    );
    vi.mocked(pixelmatchMock.default).mockImplementation((designPixels, screenshotPixels) => {
      // fallbackIgnoreRegions はcrop前の領域を保持し、crop後入力も従来どおり復元する。
      expect(designPixels[0]).toBe(0);
      expect(screenshotPixels[0]).toBe(0);
      expect(designPixels[100 * 100 * 4]).toBe(255);
      expect(screenshotPixels[150 * 100 * 4]).toBe(0);
      return 0;
    });
    const { compareImages } = await import("./image-compare-service.js");
    const pending = compareImages({
      designBase64: Buffer.alloc(100).toString("base64"),
      screenshotBase64: Buffer.alloc(100).toString("base64"),
      cropRegion: { x: 0, y: 150, width: 100, height: 50 },
      ignoreRegions: [{ x: 0, y: 0, width: 10, height: 10 }],
      fallbackIgnoreRegions: [{ x: 0, y: 0, width: 10, height: 72 }],
    });
    if (screenshotHeight === 100) {
      await expect(pending).rejects.toThrow("Cannot restore post-crop ignore regions");
      expect(pixelmatchMock.default).not.toHaveBeenCalled();
    } else {
      const result = await pending;
      expect(result.normalization?.cropApplied).toBe(false);
      // 差分本体に加え、diffPixelCount=0 のとき threshold=0 で未満差分を数える
      // 2回目の呼出しが正当 (designdiff#218)。mask 復元の検証は呼出しごとの
      // mock 内 assertion が担う。
      expect(pixelmatchMock.default).toHaveBeenCalledTimes(2);
    }
    expect(instances.every((instance) => instance.extract.mock.calls.length === 0)).toBe(true);
  });

  it("高さ差がある場合は輝度プロファイルの相関で top offset を検出すること", async () => {
    const pixelmatchMock = await import("pixelmatch");

    const width = 4;
    const designHeight = 4;
    const screenshotHeight = 6;
    const topOffset = 2;
    const designMetadataInstance = createMockSharpInstance({
      width,
      height: designHeight,
    });
    const screenshotMetadataInstance = createMockSharpInstance({
      width,
      height: screenshotHeight,
    });
    const finalDesignMetadataInstance = createMockSharpInstance({
      width,
      height: designHeight,
    });
    const finalScreenshotMetadataInstance = createMockSharpInstance({
      width,
      height: screenshotHeight,
    });
    const contentRawInstance = createMockSharpInstance({
      width,
      height: designHeight,
    });
    const screenshotAnchorRawInstance = createMockSharpInstance({
      width,
      height: screenshotHeight,
    });
    const canvasInstance = createMockSharpInstance({
      width,
      height: screenshotHeight,
    });
    const designRawInstance = createMockSharpInstance({
      width,
      height: screenshotHeight,
    });
    const screenshotRawInstance = createMockSharpInstance({
      width,
      height: screenshotHeight,
    });
    const diffImageInstance = createMockSharpInstance({
      width,
      height: screenshotHeight,
    });

    const makeRaw = (rowValues: readonly number[]) =>
      Buffer.from(
        rowValues.flatMap((value) =>
          Array.from({ length: width }, () => [value, value, value, 255]).flat(),
        ),
      );
    const contentRaw = makeRaw([30, 90, 150, 210]);
    const screenshotRaw = makeRaw([250, 240, 30, 90, 150, 210]);
    const alignedDesignRaw = Buffer.from(screenshotRaw);
    for (let y = 0; y < topOffset; y += 1) {
      for (let x = 0; x < width; x += 1) {
        alignedDesignRaw[(y * width + x) * 4 + 3] = 0;
      }
    }

    contentRawInstance.toBuffer.mockImplementation((options?: { resolveWithObject?: boolean }) =>
      Promise.resolve(options?.resolveWithObject ? { data: contentRaw, info: {} } : contentRaw),
    );
    screenshotAnchorRawInstance.toBuffer.mockImplementation(
      (options?: { resolveWithObject?: boolean }) =>
        Promise.resolve(
          options?.resolveWithObject ? { data: screenshotRaw, info: {} } : screenshotRaw,
        ),
    );
    designRawInstance.toBuffer.mockResolvedValue(alignedDesignRaw);
    screenshotRawInstance.toBuffer.mockResolvedValue(screenshotRaw);
    mockSharpFn
      .mockReturnValueOnce(designMetadataInstance)
      .mockReturnValueOnce(screenshotMetadataInstance)
      .mockReturnValueOnce(finalDesignMetadataInstance)
      .mockReturnValueOnce(finalScreenshotMetadataInstance)
      .mockReturnValueOnce(contentRawInstance)
      .mockReturnValueOnce(screenshotAnchorRawInstance)
      .mockReturnValueOnce(canvasInstance)
      .mockReturnValueOnce(designRawInstance)
      .mockReturnValueOnce(screenshotRawInstance)
      .mockReturnValueOnce(diffImageInstance);
    vi.mocked(pixelmatchMock.default).mockImplementation((designInput, screenshotInput) => {
      let diffCount = 0;
      for (let i = 0; i < designInput.length; i += 4) {
        if (designInput[i] !== screenshotInput[i]) diffCount += 1;
      }
      return diffCount;
    });

    const { compareImages } = await import("./image-compare-service.js");

    const dummyBase64 = Buffer.alloc(100).toString("base64");
    await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
    });

    expect(canvasInstance.composite).toHaveBeenCalledWith([
      {
        input: contentRaw,
        raw: { width, height: designHeight, channels: 4 },
        left: 0,
        top: topOffset,
      },
    ]);
  });

  it("相関が弱い場合は誤検出を避けて offset 0 にフォールバックすること", async () => {
    const pixelmatchMock = await import("pixelmatch");

    const width = 3;
    const designHeight = 2;
    const screenshotHeight = 4;
    const designMetadataInstance = createMockSharpInstance({
      width,
      height: designHeight,
    });
    const screenshotMetadataInstance = createMockSharpInstance({
      width,
      height: screenshotHeight,
    });
    const finalDesignMetadataInstance = createMockSharpInstance({
      width,
      height: designHeight,
    });
    const finalScreenshotMetadataInstance = createMockSharpInstance({
      width,
      height: screenshotHeight,
    });
    const contentRawInstance = createMockSharpInstance({
      width,
      height: designHeight,
    });
    const screenshotAnchorRawInstance = createMockSharpInstance({
      width,
      height: screenshotHeight,
    });
    const canvasInstance = createMockSharpInstance({
      width,
      height: screenshotHeight,
    });
    const designRawInstance = createMockSharpInstance({
      width,
      height: screenshotHeight,
    });
    const screenshotRawInstance = createMockSharpInstance({
      width,
      height: screenshotHeight,
    });
    const diffImageInstance = createMockSharpInstance({
      width,
      height: screenshotHeight,
    });
    const flatDesign = Buffer.alloc(width * designHeight * 4, 128);
    const flatScreenshot = Buffer.alloc(width * screenshotHeight * 4, 128);
    for (let i = 3; i < flatDesign.length; i += 4) flatDesign[i] = 255;
    for (let i = 3; i < flatScreenshot.length; i += 4) flatScreenshot[i] = 255;

    contentRawInstance.toBuffer.mockImplementation((options?: { resolveWithObject?: boolean }) =>
      Promise.resolve(options?.resolveWithObject ? { data: flatDesign, info: {} } : flatDesign),
    );
    screenshotAnchorRawInstance.toBuffer.mockImplementation(
      (options?: { resolveWithObject?: boolean }) =>
        Promise.resolve(
          options?.resolveWithObject ? { data: flatScreenshot, info: {} } : flatScreenshot,
        ),
    );
    designRawInstance.toBuffer.mockResolvedValue(flatScreenshot);
    screenshotRawInstance.toBuffer.mockResolvedValue(flatScreenshot);
    mockSharpFn
      .mockReturnValueOnce(designMetadataInstance)
      .mockReturnValueOnce(screenshotMetadataInstance)
      .mockReturnValueOnce(finalDesignMetadataInstance)
      .mockReturnValueOnce(finalScreenshotMetadataInstance)
      .mockReturnValueOnce(contentRawInstance)
      .mockReturnValueOnce(screenshotAnchorRawInstance)
      .mockReturnValueOnce(canvasInstance)
      .mockReturnValueOnce(designRawInstance)
      .mockReturnValueOnce(screenshotRawInstance)
      .mockReturnValueOnce(diffImageInstance);
    vi.mocked(pixelmatchMock.default).mockReturnValue(0);

    const { compareImages } = await import("./image-compare-service.js");

    const dummyBase64 = Buffer.alloc(100).toString("base64");
    await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
    });

    expect(canvasInstance.composite).toHaveBeenCalledWith([
      {
        input: flatDesign,
        raw: { width, height: designHeight, channels: 4 },
        left: 0,
        top: 0,
      },
    ]);
  });

  it("幅差がある場合は輝度プロファイルの相関で left offset を検出すること", async () => {
    const pixelmatchMock = await import("pixelmatch");

    const finalDesignWidth = 4;
    const finalDesignHeight = 4;
    const finalScreenshotWidth = 7;
    const finalScreenshotHeight = 4;
    const leftOffset = 2;
    const designMetadataInstance = createMockSharpInstance({
      width: finalScreenshotWidth,
      height: finalScreenshotHeight,
    });
    const screenshotMetadataInstance = createMockSharpInstance({
      width: finalScreenshotWidth,
      height: finalScreenshotHeight,
    });
    const finalDesignMetadataInstance = createMockSharpInstance({
      width: finalDesignWidth,
      height: finalDesignHeight,
    });
    const finalScreenshotMetadataInstance = createMockSharpInstance({
      width: finalScreenshotWidth,
      height: finalScreenshotHeight,
    });
    const contentRawInstance = createMockSharpInstance({
      width: finalDesignWidth,
      height: finalDesignHeight,
    });
    const screenshotAnchorRawInstance = createMockSharpInstance({
      width: finalScreenshotWidth,
      height: finalScreenshotHeight,
    });
    const canvasInstance = createMockSharpInstance({
      width: finalScreenshotWidth,
      height: finalScreenshotHeight,
    });
    const designRawInstance = createMockSharpInstance({
      width: finalScreenshotWidth,
      height: finalScreenshotHeight,
    });
    const screenshotRawInstance = createMockSharpInstance({
      width: finalScreenshotWidth,
      height: finalScreenshotHeight,
    });
    const diffImageInstance = createMockSharpInstance({
      width: finalScreenshotWidth,
      height: finalScreenshotHeight,
    });

    const makeRaw = (columnValues: readonly number[], height: number) =>
      Buffer.from(
        Array.from({ length: height }, () =>
          columnValues.flatMap((value) => [value, value, value, 255]),
        ).flat(),
      );
    const contentRaw = makeRaw([30, 90, 150, 210], finalDesignHeight);
    const screenshotRaw = makeRaw([250, 240, 30, 90, 150, 210, 10], finalScreenshotHeight);

    contentRawInstance.toBuffer.mockImplementation((options?: { resolveWithObject?: boolean }) =>
      Promise.resolve(options?.resolveWithObject ? { data: contentRaw, info: {} } : contentRaw),
    );
    screenshotAnchorRawInstance.toBuffer.mockImplementation(
      (options?: { resolveWithObject?: boolean }) =>
        Promise.resolve(
          options?.resolveWithObject ? { data: screenshotRaw, info: {} } : screenshotRaw,
        ),
    );
    designRawInstance.toBuffer.mockResolvedValue(screenshotRaw);
    screenshotRawInstance.toBuffer.mockResolvedValue(screenshotRaw);
    mockSharpFn
      .mockReturnValueOnce(designMetadataInstance)
      .mockReturnValueOnce(screenshotMetadataInstance)
      .mockReturnValueOnce(finalDesignMetadataInstance)
      .mockReturnValueOnce(finalScreenshotMetadataInstance)
      .mockReturnValueOnce(contentRawInstance)
      .mockReturnValueOnce(screenshotAnchorRawInstance)
      .mockReturnValueOnce(canvasInstance)
      .mockReturnValueOnce(designRawInstance)
      .mockReturnValueOnce(screenshotRawInstance)
      .mockReturnValueOnce(diffImageInstance);
    vi.mocked(pixelmatchMock.default).mockReturnValue(0);

    const { compareImages } = await import("./image-compare-service.js");

    const dummyBase64 = Buffer.alloc(100).toString("base64");
    await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
    });

    expect(canvasInstance.composite).toHaveBeenCalledWith([
      {
        input: contentRaw,
        raw: {
          width: finalDesignWidth,
          height: finalDesignHeight,
          channels: 4,
        },
        left: leftOffset,
        top: 0,
      },
    ]);
  });

  it("水平相関が弱い場合は旧 contain/top と同じ中央寄せ left にフォールバックすること", async () => {
    const pixelmatchMock = await import("pixelmatch");

    const finalDesignWidth = 4;
    const finalDesignHeight = 8;
    const finalScreenshotWidth = 6;
    const finalScreenshotHeight = 6;
    const contentWidth = 3;
    const contentHeight = 6;
    const maxLeft = finalScreenshotWidth - contentWidth;
    const centeredLeft = Math.floor(maxLeft / 2);
    const designMetadataInstance = createMockSharpInstance({
      width: finalScreenshotWidth,
      height: finalScreenshotHeight,
    });
    const screenshotMetadataInstance = createMockSharpInstance({
      width: finalScreenshotWidth,
      height: finalScreenshotHeight,
    });
    const finalDesignMetadataInstance = createMockSharpInstance({
      width: finalDesignWidth,
      height: finalDesignHeight,
    });
    const finalScreenshotMetadataInstance = createMockSharpInstance({
      width: finalScreenshotWidth,
      height: finalScreenshotHeight,
    });
    const contentRawInstance = createMockSharpInstance({
      width: contentWidth,
      height: contentHeight,
    });
    const screenshotAnchorRawInstance = createMockSharpInstance({
      width: finalScreenshotWidth,
      height: finalScreenshotHeight,
    });
    const canvasInstance = createMockSharpInstance({
      width: finalScreenshotWidth,
      height: finalScreenshotHeight,
    });
    const designRawInstance = createMockSharpInstance({
      width: finalScreenshotWidth,
      height: finalScreenshotHeight,
    });
    const screenshotRawInstance = createMockSharpInstance({
      width: finalScreenshotWidth,
      height: finalScreenshotHeight,
    });
    const diffImageInstance = createMockSharpInstance({
      width: finalScreenshotWidth,
      height: finalScreenshotHeight,
    });
    const flatDesign = Buffer.alloc(contentWidth * contentHeight * 4, 128);
    const flatScreenshot = Buffer.alloc(finalScreenshotWidth * finalScreenshotHeight * 4, 128);
    for (let i = 3; i < flatDesign.length; i += 4) flatDesign[i] = 255;
    for (let i = 3; i < flatScreenshot.length; i += 4) flatScreenshot[i] = 255;

    contentRawInstance.toBuffer.mockImplementation((options?: { resolveWithObject?: boolean }) =>
      Promise.resolve(options?.resolveWithObject ? { data: flatDesign, info: {} } : flatDesign),
    );
    screenshotAnchorRawInstance.toBuffer.mockImplementation(
      (options?: { resolveWithObject?: boolean }) =>
        Promise.resolve(
          options?.resolveWithObject ? { data: flatScreenshot, info: {} } : flatScreenshot,
        ),
    );
    designRawInstance.toBuffer.mockResolvedValue(flatScreenshot);
    screenshotRawInstance.toBuffer.mockResolvedValue(flatScreenshot);
    mockSharpFn
      .mockReturnValueOnce(designMetadataInstance)
      .mockReturnValueOnce(screenshotMetadataInstance)
      .mockReturnValueOnce(finalDesignMetadataInstance)
      .mockReturnValueOnce(finalScreenshotMetadataInstance)
      .mockReturnValueOnce(contentRawInstance)
      .mockReturnValueOnce(screenshotAnchorRawInstance)
      .mockReturnValueOnce(canvasInstance)
      .mockReturnValueOnce(designRawInstance)
      .mockReturnValueOnce(screenshotRawInstance)
      .mockReturnValueOnce(diffImageInstance);
    vi.mocked(pixelmatchMock.default).mockReturnValue(0);

    const { compareImages } = await import("./image-compare-service.js");

    const dummyBase64 = Buffer.alloc(100).toString("base64");
    await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
    });

    expect(canvasInstance.composite).toHaveBeenCalledWith([
      {
        input: flatDesign,
        raw: { width: contentWidth, height: contentHeight, channels: 4 },
        left: centeredLeft,
        top: 0,
      },
    ]);
  });

  it("cropRegion が画像範囲を超える場合は抽出範囲をクランプすること", async () => {
    const pixelmatchMock = await import("pixelmatch");

    const designMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const screenshotMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const designCropMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const designCropInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const screenshotCropMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const screenshotCropInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const croppedDesignMetadataInstance = createMockSharpInstance({
      width: 10,
      height: 5,
    });
    const croppedScreenshotMetadataInstance = createMockSharpInstance({
      width: 10,
      height: 5,
    });
    const designRawInstance = createMockSharpInstance({ width: 10, height: 5 });
    const screenshotRawInstance = createMockSharpInstance({
      width: 10,
      height: 5,
    });
    const diffImageInstance = createMockSharpInstance({ width: 10, height: 5 });

    mockSharpFn
      .mockReturnValueOnce(designMetadataInstance)
      .mockReturnValueOnce(screenshotMetadataInstance)
      .mockReturnValueOnce(designCropMetadataInstance)
      .mockReturnValueOnce(designCropInstance)
      .mockReturnValueOnce(screenshotCropMetadataInstance)
      .mockReturnValueOnce(screenshotCropInstance)
      .mockReturnValueOnce(croppedDesignMetadataInstance)
      .mockReturnValueOnce(croppedScreenshotMetadataInstance)
      .mockReturnValueOnce(designRawInstance)
      .mockReturnValueOnce(screenshotRawInstance)
      .mockReturnValueOnce(diffImageInstance);
    vi.mocked(pixelmatchMock.default).mockReturnValue(0);

    const { compareImages } = await import("./image-compare-service.js");

    const dummyBase64 = Buffer.alloc(100).toString("base64");
    const result = await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
      cropRegion: { x: 90, y: 95, width: 50, height: 50 },
    });

    expect(designCropInstance.extract).toHaveBeenCalledWith({
      left: 90,
      top: 95,
      width: 10,
      height: 5,
    });
    expect(screenshotCropInstance.extract).toHaveBeenCalledWith({
      left: 90,
      top: 95,
      width: 10,
      height: 5,
    });
    expect(result.normalization?.cropApplied).toBe(true);
    expect(result.normalization?.cropRegion).toEqual({
      x: 90,
      y: 95,
      width: 10,
      height: 5,
    });
  });

  it("cropRegion が負の座標から始まる場合は画像内の交差範囲だけを抽出すること", async () => {
    const pixelmatchMock = await import("pixelmatch");

    const designMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const screenshotMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const designCropMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const designCropInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const screenshotCropMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const screenshotCropInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const croppedDesignMetadataInstance = createMockSharpInstance({
      width: 10,
      height: 15,
    });
    const croppedScreenshotMetadataInstance = createMockSharpInstance({
      width: 10,
      height: 15,
    });
    const designRawInstance = createMockSharpInstance({
      width: 10,
      height: 15,
    });
    const screenshotRawInstance = createMockSharpInstance({
      width: 10,
      height: 15,
    });
    const diffImageInstance = createMockSharpInstance({
      width: 10,
      height: 15,
    });

    mockSharpFn
      .mockReturnValueOnce(designMetadataInstance)
      .mockReturnValueOnce(screenshotMetadataInstance)
      .mockReturnValueOnce(designCropMetadataInstance)
      .mockReturnValueOnce(designCropInstance)
      .mockReturnValueOnce(screenshotCropMetadataInstance)
      .mockReturnValueOnce(screenshotCropInstance)
      .mockReturnValueOnce(croppedDesignMetadataInstance)
      .mockReturnValueOnce(croppedScreenshotMetadataInstance)
      .mockReturnValueOnce(designRawInstance)
      .mockReturnValueOnce(screenshotRawInstance)
      .mockReturnValueOnce(diffImageInstance);
    vi.mocked(pixelmatchMock.default).mockReturnValue(0);

    const { compareImages } = await import("./image-compare-service.js");

    const dummyBase64 = Buffer.alloc(100).toString("base64");
    const result = await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
      cropRegion: { x: -10, y: -5, width: 20, height: 20 },
    });

    expect(designCropInstance.extract).toHaveBeenCalledWith({
      left: 0,
      top: 0,
      width: 10,
      height: 15,
    });
    expect(screenshotCropInstance.extract).toHaveBeenCalledWith({
      left: 0,
      top: 0,
      width: 10,
      height: 15,
    });
    expect(result.normalization?.cropApplied).toBe(true);
    expect(result.normalization?.cropRegion).toEqual({
      x: 0,
      y: 0,
      width: 10,
      height: 15,
    });
  });

  it("cropRegion に有限でない値がある場合は警告して元のバッファを使うこと", async () => {
    const pixelmatchMock = await import("pixelmatch");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const designMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const screenshotMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const designCropMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const screenshotCropMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const finalDesignMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const finalScreenshotMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const designRawInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const screenshotRawInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const diffImageInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });

    mockSharpFn
      .mockReturnValueOnce(designMetadataInstance)
      .mockReturnValueOnce(screenshotMetadataInstance)
      .mockReturnValueOnce(designCropMetadataInstance)
      .mockReturnValueOnce(screenshotCropMetadataInstance)
      .mockReturnValueOnce(finalDesignMetadataInstance)
      .mockReturnValueOnce(finalScreenshotMetadataInstance)
      .mockReturnValueOnce(designRawInstance)
      .mockReturnValueOnce(screenshotRawInstance)
      .mockReturnValueOnce(diffImageInstance);
    vi.mocked(pixelmatchMock.default).mockReturnValue(0);

    const { compareImages } = await import("./image-compare-service.js");

    const dummyBase64 = Buffer.alloc(100).toString("base64");
    const result = await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
      cropRegion: { x: Number.NaN, y: 0, width: 10, height: 10 },
    });

    expect(warnSpy).toHaveBeenCalledOnce();
    expect(warnSpy).toHaveBeenCalledWith(
      "Crop region has no valid common image bounds; returning both original image buffers.",
    );
    expect(designCropMetadataInstance.extract).not.toHaveBeenCalled();
    expect(screenshotCropMetadataInstance.extract).not.toHaveBeenCalled();
    expect(result.normalization?.cropApplied).toBe(false);
    expect(result.normalization?.cropRegion).toBeUndefined();
  });

  it("cropRegion が画像範囲外の場合は警告して元のバッファを使うこと", async () => {
    const pixelmatchMock = await import("pixelmatch");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const designMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const screenshotMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const designCropMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const screenshotCropMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const finalDesignMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const finalScreenshotMetadataInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const designRawInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const screenshotRawInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });
    const diffImageInstance = createMockSharpInstance({
      width: 100,
      height: 100,
    });

    mockSharpFn
      .mockReturnValueOnce(designMetadataInstance)
      .mockReturnValueOnce(screenshotMetadataInstance)
      .mockReturnValueOnce(designCropMetadataInstance)
      .mockReturnValueOnce(screenshotCropMetadataInstance)
      .mockReturnValueOnce(finalDesignMetadataInstance)
      .mockReturnValueOnce(finalScreenshotMetadataInstance)
      .mockReturnValueOnce(designRawInstance)
      .mockReturnValueOnce(screenshotRawInstance)
      .mockReturnValueOnce(diffImageInstance);
    vi.mocked(pixelmatchMock.default).mockReturnValue(0);

    const { compareImages } = await import("./image-compare-service.js");

    const dummyBase64 = Buffer.alloc(100).toString("base64");
    const result = await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
      cropRegion: { x: 100, y: 0, width: 10, height: 10 },
    });

    expect(warnSpy).toHaveBeenCalledOnce();
    expect(warnSpy).toHaveBeenCalledWith(
      "Crop region has no valid common image bounds; returning both original image buffers.",
    );
    expect(designCropMetadataInstance.extract).not.toHaveBeenCalled();
    expect(screenshotCropMetadataInstance.extract).not.toHaveBeenCalled();
    expect(result.normalization?.cropApplied).toBe(false);
    expect(result.normalization?.cropRegion).toBeUndefined();
  });

  it("無効な画像データを渡すとエラーになること", async () => {
    const mockInstance = createMockSharpInstance({ width: 0, height: 0 });
    mockSharpFn.mockReturnValue(mockInstance);

    const { compareImages } = await import("./image-compare-service.js");

    await expect(
      compareImages({
        designBase64: "invalid",
        screenshotBase64: "invalid",
      }),
    ).rejects.toThrow("Invalid image dimensions");
  });

  it("grid が差分領域を返せない場合は flood fallback を telemetry に記録すること", async () => {
    const pixelmatchMock = await import("pixelmatch");
    const sharedMock = await import("@figdiff/shared");

    const width = 1001;
    const height = 1000;
    const designMetadataInstance = createMockSharpInstance({ width, height });
    const screenshotMetadataInstance = createMockSharpInstance({
      width,
      height,
    });
    const finalDesignMetadataInstance = createMockSharpInstance({
      width,
      height,
    });
    const finalScreenshotMetadataInstance = createMockSharpInstance({
      width,
      height,
    });
    const designRawInstance = createMockSharpInstance({ width, height });
    const screenshotRawInstance = createMockSharpInstance({ width, height });
    const diffImageInstance = createMockSharpInstance({ width, height });

    mockSharpFn
      .mockReturnValueOnce(designMetadataInstance)
      .mockReturnValueOnce(screenshotMetadataInstance)
      .mockReturnValueOnce(finalDesignMetadataInstance)
      .mockReturnValueOnce(finalScreenshotMetadataInstance)
      .mockReturnValueOnce(designRawInstance)
      .mockReturnValueOnce(screenshotRawInstance)
      .mockReturnValueOnce(diffImageInstance);
    vi.mocked(pixelmatchMock.default).mockReturnValue(1);
    vi.mocked(sharedMock.clusterDiffPixels).mockReturnValue([
      {
        id: 0,
        bounds: { x: 0, y: 0, width: 10, height: 1 },
        diffPixelCount: 10,
        nearbyNodeIds: [],
        nearbyNodeNames: [],
      },
    ]);

    const { compareImages } = await import("./image-compare-service.js");
    const dummyBase64 = Buffer.alloc(100).toString("base64");

    const result = await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
    });

    expect(result.clusterTelemetry).toMatchObject({
      requestedMode: "auto",
      usedMode: "flood",
      fallbackUsed: true,
      fallbackReason: "grid-empty-with-diff",
      regionCount: 1,
    });
    expect(result.clusterTelemetry?.wallMs).toBeGreaterThanOrEqual(0);
  });

  it("大きな画像で grid が予算超過した場合は flood をスキップしてタイル領域を返すこと", async () => {
    const pixelmatchMock = await import("pixelmatch");
    const sharedMock = await import("@figdiff/shared");

    const width = 1501;
    const height = 1200;
    const designMetadataInstance = createMockSharpInstance({ width, height });
    const screenshotMetadataInstance = createMockSharpInstance({
      width,
      height,
    });
    const finalDesignMetadataInstance = createMockSharpInstance({
      width,
      height,
    });
    const finalScreenshotMetadataInstance = createMockSharpInstance({
      width,
      height,
    });
    const designRawInstance = createMockSharpInstance({ width, height });
    const screenshotRawInstance = createMockSharpInstance({ width, height });
    const diffImageInstance = createMockSharpInstance({ width, height });

    mockSharpFn
      .mockReturnValueOnce(designMetadataInstance)
      .mockReturnValueOnce(screenshotMetadataInstance)
      .mockReturnValueOnce(finalDesignMetadataInstance)
      .mockReturnValueOnce(finalScreenshotMetadataInstance)
      .mockReturnValueOnce(designRawInstance)
      .mockReturnValueOnce(screenshotRawInstance)
      .mockReturnValueOnce(diffImageInstance);

    vi.mocked(pixelmatchMock.default).mockImplementation((_a, _b, diffPixels) => {
      let count = 0;
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          const index = ((24 + y) * width + (24 + x)) * 4;
          diffPixels[index] = 255;
          diffPixels[index + 3] = 255;
          count++;
        }
      }
      return count;
    });

    const clusterDiffPixelsGridDetailedSpy = vi
      .spyOn(sharedMock, "clusterDiffPixelsGridDetailed")
      .mockReturnValue({
        regions: [],
        aborted: true,
        abortReason: "wall-budget-exceeded",
        wallMs: 5010,
        budgetMs: 5000,
        hotCellRatio: 0.9,
      });
    const clusterDiffPixelsSpy = vi
      .spyOn(sharedMock, "clusterDiffPixels")
      .mockImplementation(() => {
        throw new Error("flood fallback should be skipped");
      });

    const { compareImages } = await import("./image-compare-service.js");
    const dummyBase64 = Buffer.alloc(100).toString("base64");
    const result = await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
    });

    expect(clusterDiffPixelsGridDetailedSpy).toHaveBeenCalledOnce();
    expect(clusterDiffPixelsSpy).not.toHaveBeenCalled();
    expect(result.clusterTelemetry).toMatchObject({
      requestedMode: "auto",
      usedMode: "grid",
      fallbackUsed: true,
      fallbackReason: "wall-budget-exceeded",
      budgetMs: 5000,
    });
    // 時間切れは「差分が全面に広がっている」証拠にならないので、
    // 見つけた大まかな位置はそのまま返す。
    expect(result.clusterCollapse).toBeUndefined();
    expect(result.diffRegions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          bounds: { x: 0, y: 0, width: 192, height: 192 },
          diffPixelCount: 64,
        }),
      ]),
    );
    // 1501×1200×4 ≈ 7.2 MB buffer + pixel loop is slow on CI runners; 60 s avoids flaky timeout.
  }, 60000);

  it("quick tile fallback はリージョン数を上限で打ち切り、決定的な順序で返すこと", async () => {
    const pixelmatchMock = await import("pixelmatch");
    const sharedMock = await import("@figdiff/shared");

    const width = 1600;
    const height = 1200;
    const designMetadataInstance = createMockSharpInstance({ width, height });
    const screenshotMetadataInstance = createMockSharpInstance({
      width,
      height,
    });
    const finalDesignMetadataInstance = createMockSharpInstance({
      width,
      height,
    });
    const finalScreenshotMetadataInstance = createMockSharpInstance({
      width,
      height,
    });
    const designRawInstance = createMockSharpInstance({ width, height });
    const screenshotRawInstance = createMockSharpInstance({ width, height });
    const diffImageInstance = createMockSharpInstance({ width, height });

    mockSharpFn
      .mockReturnValueOnce(designMetadataInstance)
      .mockReturnValueOnce(screenshotMetadataInstance)
      .mockReturnValueOnce(finalDesignMetadataInstance)
      .mockReturnValueOnce(finalScreenshotMetadataInstance)
      .mockReturnValueOnce(designRawInstance)
      .mockReturnValueOnce(screenshotRawInstance)
      .mockReturnValueOnce(diffImageInstance);

    vi.mocked(pixelmatchMock.default).mockImplementation((_a, _b, diffPixels) => {
      for (let i = 0; i < diffPixels.length; i += 4) {
        diffPixels[i] = 255;
        diffPixels[i + 3] = 255;
      }
      return width * height;
    });

    vi.spyOn(sharedMock, "clusterDiffPixelsGridDetailed").mockReturnValue({
      regions: [],
      aborted: true,
      abortReason: "wall-budget-exceeded",
      wallMs: 5100,
      budgetMs: 5000,
      hotCellRatio: 1,
    });

    const { compareImages } = await import("./image-compare-service.js");
    const dummyBase64 = Buffer.alloc(100).toString("base64");
    const result = await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
    });

    expect(result.clusterCollapse).toBeUndefined();
    expect(result.diffRegions.length).toBeLessThanOrEqual(60);
    expect(result.diffRegions[0]?.id).toBe(0);
    expect(result.diffRegions[0]?.bounds).toEqual({
      x: 0,
      y: 0,
      width: 192,
      height: 192,
    });
    expect(result.diffRegions.at(-1)?.id).toBe(result.diffRegions.length - 1);
    // 粗い位置タイルは連結した差分クラスタではない。全面へ隙間なく並ぶ固定格子を
    // 字形・トークン・折り返しの証明窓に使うと、無関係な領域を結合した偽の証拠になる。
    expect(
      result.diffReport?.regionScores.every(
        (region) =>
          region.sameTokenRasterization === undefined &&
          region.glyphEdgeRasterization === undefined &&
          region.textReflow === undefined,
      ),
    ).toBe(true);
    expect(
      result.diffReport?.regionScores.every(
        (region) =>
          Object.keys(region.bbox).length === 4 &&
          Object.keys(region.bbox).every((key) => ["x", "y", "w", "h"].includes(key)),
      ),
    ).toBe(true);
    // 1600×1200×4 ≈ 7.7 MB buffer + pixel loop is slow on CI runners; 60 s avoids flaky timeout.
  }, 60000);
  it("大きな anchor 探索でも stride 後の精密化で正しい offset を返すこと", async () => {
    const { detectBestAnchorOffset } = await import("./image-compare-service.js");
    const designProfile = Float64Array.from(
      Array.from({ length: 100 }, (_, index) => 80 + Math.sin(index / 3) * 40 + index / 5),
    );
    const referenceProfile = new Float64Array(5100);
    const offset = 3457;
    referenceProfile.set(designProfile, offset);

    expect(detectBestAnchorOffset(designProfile, referenceProfile, 5000)).toBe(offset);
  });

  it("anchor 探索用の輝度プロファイルから ignoreRegions の画素を除外すること", async () => {
    const { zeroIgnoredPixelsForAnchor } = await import("./image-compare-service.js");
    const width = 3;
    const height = 2;
    const raw = Buffer.from([
      10, 10, 10, 255, 20, 20, 20, 255, 10, 10, 10, 255, 20, 20, 20, 255, 50, 50, 50, 255, 60, 60,
      60, 255,
    ]);

    const masked = zeroIgnoredPixelsForAnchor(raw, width, height, [
      { x: 1, y: 0, width: 2, height: 1 },
    ]);

    expect(masked).not.toBe(raw);
    expect(masked[7]).toBe(0);
    expect(masked[11]).toBe(0);
    expect(masked[3]).toBe(255);
    expect(raw[7]).toBe(255);
  });

  it("横方向 anchor は検出済み縦 window の列輝度だけで left offset を検出すること", async () => {
    const { columnLuminanceProfile, detectBestAnchorOffset } = await import(
      "./image-compare-service.js"
    );
    const screenshotWidth = 4;
    const screenshotHeight = 4;
    const designRaw = Buffer.from([
      10, 10, 10, 255, 200, 200, 200, 255, 50, 50, 50, 255, 240, 240, 240, 255,
    ]);
    const screenshotRaw = Buffer.alloc(screenshotWidth * screenshotHeight * 4);
    const setPixel = (x: number, y: number, value: number, alpha = 255) => {
      const index = (y * screenshotWidth + x) * 4;
      screenshotRaw[index] = value;
      screenshotRaw[index + 1] = value;
      screenshotRaw[index + 2] = value;
      screenshotRaw[index + 3] = alpha;
    };
    [
      [0, 0, 0],
      [1, 0, 50],
      [2, 0, 200],
      [3, 0, 150],
      [0, 1, 0],
      [1, 1, 100],
      [2, 1, 200],
      [3, 1, 100],
    ].forEach(([x, y, value]) => {
      setPixel(x, y, value);
    });
    setPixel(1, 2, 10);
    setPixel(2, 2, 200);
    setPixel(0, 2, 100);
    setPixel(3, 2, 100);
    setPixel(1, 3, 50);
    setPixel(2, 3, 240);
    setPixel(0, 3, 100);
    setPixel(3, 3, 100);

    const designProfile = columnLuminanceProfile(designRaw, 2, 2);
    const fullHeightOffset = detectBestAnchorOffset(
      designProfile,
      columnLuminanceProfile(screenshotRaw, screenshotWidth, screenshotHeight),
      2,
      1,
    );
    const windowedOffset = detectBestAnchorOffset(
      designProfile,
      columnLuminanceProfile(screenshotRaw, screenshotWidth, screenshotHeight, 2, 4),
      2,
      1,
    );

    expect(fullHeightOffset).not.toBe(1);
    expect(windowedOffset).toBe(1);
  });

  it("非一様な上端 gap は paddingMask で差分から除外しないこと", async () => {
    const pixelmatchMock = await import("pixelmatch");
    const sharedMock = await import("@figdiff/shared");
    vi.mocked(sharedMock.clusterDiffPixels).mockReset().mockReturnValue([]);
    const width = 2;
    const designHeight = 2;
    const screenshotHeight = 3;
    const instances = Array.from({ length: 10 }, () =>
      createMockSharpInstance({ width, height: screenshotHeight }),
    );
    instances[2] = createMockSharpInstance({ width, height: designHeight });
    instances[4] = createMockSharpInstance({ width, height: designHeight });
    const contentRaw = Buffer.from([
      10, 10, 10, 255, 20, 20, 20, 255, 30, 30, 30, 255, 40, 40, 40, 255,
    ]);
    const screenshotRaw = Buffer.from([
      0, 0, 0, 255, 255, 255, 255, 255, 10, 10, 10, 255, 20, 20, 20, 255, 30, 30, 30, 255, 40, 40,
      40, 255,
    ]);
    const designRaw = Buffer.from(screenshotRaw);
    designRaw[3] = 0;
    designRaw[7] = 0;
    instances[4].toBuffer.mockImplementation((options?: { resolveWithObject?: boolean }) =>
      Promise.resolve(options?.resolveWithObject ? { data: contentRaw, info: {} } : contentRaw),
    );
    instances[5].toBuffer.mockImplementation((options?: { resolveWithObject?: boolean }) =>
      Promise.resolve(
        options?.resolveWithObject ? { data: screenshotRaw, info: {} } : screenshotRaw,
      ),
    );
    instances[7].toBuffer.mockResolvedValue(designRaw);
    instances[8].toBuffer.mockResolvedValue(screenshotRaw);
    mockSharpFn.mockReset();
    instances.forEach((instance) => {
      mockSharpFn.mockReturnValueOnce(instance);
    });
    vi.mocked(pixelmatchMock.default).mockImplementation((designInput) => {
      expect(designInput[3]).toBe(0);
      expect(designInput[7]).toBe(0);
      return 2;
    });

    const { compareImages } = await import("./image-compare-service.js");
    const dummyBase64 = Buffer.alloc(100).toString("base64");
    const result = await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
    });

    expect(result.normalization?.containResized).toBe(true);
  });

  it("一様な上端 gap は従来どおり paddingMask で差分から除外すること", async () => {
    const pixelmatchMock = await import("pixelmatch");
    const sharedMock = await import("@figdiff/shared");
    vi.mocked(sharedMock.clusterDiffPixels).mockReset().mockReturnValue([]);
    const width = 2;
    const designHeight = 2;
    const screenshotHeight = 3;
    const instances = Array.from({ length: 10 }, () =>
      createMockSharpInstance({ width, height: screenshotHeight }),
    );
    instances[2] = createMockSharpInstance({ width, height: designHeight });
    instances[4] = createMockSharpInstance({ width, height: designHeight });
    const contentRaw = Buffer.from([
      10, 10, 10, 255, 20, 20, 20, 255, 10, 10, 10, 255, 20, 20, 20, 255,
    ]);
    const screenshotRaw = Buffer.from([
      10, 10, 10, 255, 20, 20, 20, 255, 10, 10, 10, 255, 20, 20, 20, 255, 30, 30, 30, 255, 40, 40,
      40, 255,
    ]);
    const designRaw = Buffer.from(screenshotRaw);
    designRaw[3] = 0;
    designRaw[7] = 0;
    instances[4].toBuffer.mockImplementation((options?: { resolveWithObject?: boolean }) =>
      Promise.resolve(options?.resolveWithObject ? { data: contentRaw, info: {} } : contentRaw),
    );
    instances[5].toBuffer.mockImplementation((options?: { resolveWithObject?: boolean }) =>
      Promise.resolve(
        options?.resolveWithObject ? { data: screenshotRaw, info: {} } : screenshotRaw,
      ),
    );
    instances[7].toBuffer.mockResolvedValue(designRaw);
    instances[8].toBuffer.mockResolvedValue(screenshotRaw);
    mockSharpFn.mockReset();
    instances.forEach((instance) => {
      mockSharpFn.mockReturnValueOnce(instance);
    });
    vi.mocked(pixelmatchMock.default).mockReturnValue(0);

    const { compareImages } = await import("./image-compare-service.js");
    const dummyBase64 = Buffer.alloc(100).toString("base64");
    const result = await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
    });

    expect(result.normalization?.containResized).toBe(true);
  });
  it("短い anchor buffer は mask せずそのまま返すこと", async () => {
    const { zeroIgnoredPixelsForAnchor } = await import("./image-compare-service.js");
    const raw = Buffer.from([255, 255, 255, 255]);

    expect(() =>
      zeroIgnoredPixelsForAnchor(raw, 2, 2, [{ x: 0, y: 0, width: 2, height: 2 }]),
    ).not.toThrow();
    expect(zeroIgnoredPixelsForAnchor(raw, 2, 2, [{ x: 0, y: 0, width: 2, height: 2 }])).toBe(raw);
  });

  it("短い padding 判定 buffer は安全な余白として扱うこと", async () => {
    const { isLikelyLetterboxPadding } = await import("./image-compare-service.js");
    const pixels = Buffer.from([255, 255, 255, 255]);
    const content = Buffer.alloc(2 * 2 * 4, 255);

    expect(() =>
      isLikelyLetterboxPadding(
        pixels,
        2,
        2,
        { left: 0, top: 0, width: 2, height: 2 },
        content,
        2,
        2,
        "top",
      ),
    ).not.toThrow();
    expect(
      isLikelyLetterboxPadding(
        pixels,
        2,
        2,
        { left: 0, top: 0, width: 2, height: 2 },
        content,
        2,
        2,
        "top",
      ),
    ).toBe(true);
  });

  it("一様でも content 境界色と違う gap は padding とみなさないこと", async () => {
    const { isLikelyLetterboxPadding } = await import("./image-compare-service.js");
    const pixels = Buffer.alloc(2 * 1 * 4);
    const content = Buffer.alloc(2 * 2 * 4);
    for (let i = 0; i < pixels.length; i += 4) {
      pixels[i] = 255;
      pixels[i + 3] = 255;
    }
    for (let i = 0; i < content.length; i += 4) {
      content[i] = 255;
      content[i + 1] = 255;
      content[i + 2] = 255;
      content[i + 3] = 255;
    }

    expect(
      isLikelyLetterboxPadding(
        pixels,
        2,
        1,
        { left: 0, top: 0, width: 2, height: 1 },
        content,
        2,
        2,
        "top",
      ),
    ).toBe(false);
  });

  it("一様で content 境界色と同じ gap は padding とみなすこと", async () => {
    const { isLikelyLetterboxPadding } = await import("./image-compare-service.js");
    const pixels = Buffer.alloc(2 * 1 * 4, 255);
    const content = Buffer.alloc(2 * 2 * 4, 255);

    expect(
      isLikelyLetterboxPadding(
        pixels,
        2,
        1,
        { left: 0, top: 0, width: 2, height: 1 },
        content,
        2,
        2,
        "top",
      ),
    ).toBe(true);
  });

  it("stride 探索は未サンプルの真の peak を精密化で見つけること", async () => {
    const { detectBestAnchorOffset } = await import("./image-compare-service.js");
    const designProfile = Float64Array.from(
      Array.from({ length: 120 }, (_, index) => 80 + Math.sin(index / 8) * 40 + index / 20),
    );
    const referenceProfile = new Float64Array(10_120);
    const trueOffset = 3457;
    referenceProfile.set(designProfile, trueOffset);

    expect(detectBestAnchorOffset(designProfile, referenceProfile, 10_000)).toBe(trueOffset);
  });

  it("anchors 指定時は結果に anchorCheck が付くこと", async () => {
    const pixelmatchMock = await import("pixelmatch");

    const mockInstance = createMockSharpInstance({ width: 20, height: 30 });
    mockSharpFn.mockReturnValue(mockInstance);
    vi.mocked(pixelmatchMock.default).mockReturnValue(0);

    const { compareImages } = await import("./image-compare-service.js");
    const dummyBase64 = Buffer.alloc(100).toString("base64");

    const result = await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
      anchors: [{ x: 0, y: 0, width: 10, height: 10, mode: "top-ratio", label: "card" }],
    });

    // モックの画素は全て alpha=0 なので領域は同定できず unmatched で報告される。
    // ここで確かめたいのは anchors が evaluate 経路まで届くこと。
    expect(result.anchorCheck).toBeDefined();
    expect(result.anchorCheck?.evaluated).toBe(true);
    expect(result.anchorCheck?.anchors[0]).toMatchObject({
      mode: "top-ratio",
      label: "card",
      status: "unmatched",
    });
    expect(result.anchorCheck?.verdict).toBe("fail");
  });

  it.each([
    { anchors: undefined },
    { anchors: [] },
  ])("anchors 未指定または空では結果に anchorCheck を含めないこと (%o)", async ({ anchors }) => {
    const pixelmatchMock = await import("pixelmatch");

    const mockInstance = createMockSharpInstance({ width: 10, height: 10 });
    mockSharpFn.mockReturnValue(mockInstance);
    vi.mocked(pixelmatchMock.default).mockReturnValue(0);

    const { compareImages } = await import("./image-compare-service.js");
    const dummyBase64 = Buffer.alloc(100).toString("base64");

    const result = await compareImages({
      designBase64: dummyBase64,
      screenshotBase64: dummyBase64,
      anchors,
    });

    // anchors を宣言しない比較では、結果に新しいフィールドを出さない
    // (従来の出力と同じ形を保つため)。
    expect(result.anchorCheck).toBeUndefined();
    expect("anchorCheck" in result).toBe(false);
  });
});

describe("classifyAlignmentSource", () => {
  it.each([
    0,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ])("resolveAppliedCropOriginは無効な画像寸法をnullにすること (%s)", async (invalidDimension) => {
    const { resolveAppliedCropOrigin, resolveAppliedCropRegion } = await import(
      "./image-compare-service.js"
    );
    const crop = { x: 0, y: 0, width: 10, height: 10 };
    expect(resolveAppliedCropOrigin(crop, invalidDimension, 100)).toBeNull();
    expect(resolveAppliedCropOrigin(crop, 100, invalidDimension)).toBeNull();
    expect(resolveAppliedCropRegion(crop, invalidDimension, 100)).toBeNull();
    expect(resolveAppliedCropRegion(crop, 100, invalidDimension)).toBeNull();
  });

  it("検出したずれを適用しない場合も自動検出として記録すること", async () => {
    const { classifyAlignmentSource } = await import("./image-compare-service.js");

    expect(
      classifyAlignmentSource({ translation: { x: 7, y: 0 }, applied: false }, undefined),
    ).toBe("auto");
  });

  it("自動検出したずれを適用した場合も自動検出として記録すること", async () => {
    const { classifyAlignmentSource } = await import("./image-compare-service.js");

    expect(classifyAlignmentSource({ translation: { x: 7, y: 0 }, applied: true }, undefined)).toBe(
      "auto",
    );
  });

  it("移動量0の不一致は位置合わせなしとして記録すること", async () => {
    const { classifyAlignmentSource } = await import("./image-compare-service.js");

    expect(
      classifyAlignmentSource({ translation: { x: 0, y: 0 }, applied: false }, undefined),
    ).toBe("none");
  });

  it("検証済みsystem UIの補正だけは専用の出所として記録すること", async () => {
    const { classifyAlignmentSource } = await import("./image-compare-service.js");

    expect(classifyAlignmentSource({ translation: { x: 0, y: 24 }, applied: true }, 24)).toBe(
      "verified-system-ui",
    );
    expect(classifyAlignmentSource({ translation: { x: 0, y: 24 }, applied: false }, 24)).toBe(
      "auto",
    );
  });

  it("縮小後cropの端をnative座標へ戻し、範囲を欠落させないこと", async () => {
    const { scaleWorkingCropToNative } = await import("./image-compare-service.js");

    expect(
      scaleWorkingCropToNative({ x: 10, y: 11, width: 20, height: 21 }, 1000, 1000, 333, 333),
    ).toEqual({ x: 30, y: 33, width: 61, height: 64 });
  });

  it.each([
    0,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ])("crop座標変換はworking高さ幅が有限の正数でない場合を弾くこと (%s)", async (invalidDimension) => {
    const { scaleWorkingCropToNative } = await import("./image-compare-service.js");

    expect(() =>
      scaleWorkingCropToNative(
        { x: 0, y: 0, width: 10, height: 10 },
        100,
        100,
        invalidDimension,
        100,
      ),
    ).toThrow(/finite and positive/);
    expect(() =>
      scaleWorkingCropToNative(
        { x: 0, y: 0, width: 10, height: 10 },
        100,
        100,
        100,
        invalidDimension,
      ),
    ).toThrow(/finite and positive/);
  });

  it("scaleWorkingCropToNativeは負のcrop原点を許容すること", async () => {
    const { scaleWorkingCropToNative } = await import("./image-compare-service.js");

    expect(
      scaleWorkingCropToNative({ x: -10, y: -5, width: 20, height: 15 }, 100, 100, 100, 100),
    ).toEqual({
      x: -10,
      y: -5,
      width: 20,
      height: 15,
    });
  });

  it.each([
    { x: Number.NaN, y: 0, width: 10, height: 10 },
    { x: 0, y: Number.POSITIVE_INFINITY, width: 10, height: 10 },
    { x: 0, y: 0, width: 0, height: 10 },
    { x: 0, y: 0, width: -1, height: 10 },
    { x: 0, y: 0, width: 10, height: Number.NaN },
  ])("scaleWorkingCropToNativeは無効なcrop矩形を弾くこと (%s)", async (cropRegion) => {
    const { scaleWorkingCropToNative } = await import("./image-compare-service.js");

    expect(() => scaleWorkingCropToNative(cropRegion, 100, 100, 100, 100)).toThrow(
      /Crop region must be finite/,
    );
  });
});
